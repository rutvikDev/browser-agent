import { waitForApprovedPage } from '../navigation'
import { attachTemplatePhotos, isPrivateDocPath, selectBlurredModelPhotos, type AttachPhotoResult, type PreparedPhoto } from './templatePhotos'
import { mapTemplateFields, type SavedTemplateField, type TemplateControl, type TemplateWrite } from './templateFieldMapping'
import { postingCityKey, resolveAvailablePostingCities, type PostingCity, type PostingCityOptions } from './postingCities'
import { modelScheduleDate } from './modelSchedule'
import { openingSimilarity, postingBodyHtml, postingOpeningPattern, readReferenceBody, writePostingCopy } from './postingCopy'
import { postingTitleName } from './postingTitle'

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

function templateTitleKey(text: string) {
  return text.normalize('NFKC').replace(/[\p{Cf}\uFE0E\uFE0F]/gu, '').replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim().toLowerCase()
}

export function templateIdsForTitle(templates: ExistingTemplate[], title: string) {
  const expected = templateTitleKey(title)
  return templates.filter(item => templateTitleKey(item.title) === expected).map(item => item.id)
}

export function savedTemplateId(templates: ExistingTemplate[], title: string, previousIds: number[]) {
  const matches = templateIdsForTitle(templates, title).filter(id => !previousIds.includes(id))
  if (matches.length === 1) return matches[0]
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

export async function createTemplateProofread(tabId: number, title: string) {
  const tab = await chrome.tabs.get(tabId)
  if (templatePageStage(tab.url) === 'draft') {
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

type ExistingTemplate = { title: string; edit?: string; id: number }
type Draft = { title: string; fields: SavedTemplateField[]; category?: string; photoUrls?: string[] }
type PhotoSummary = { hasFolder: boolean; folderMatched: boolean; candidateCount: number; skippedNoFace: string[]; blurErrors: string[] }
type ModelTemplateSource = { tabId: number; name: string; draft: Draft; bodyKey: string; referenceBody: string;
  photos: PreparedPhoto[]; photoSummary: PhotoSummary }

function templateBody<T extends TemplateControl>(controls: T[]) {
  const textareas = controls.filter(control => control.type === 'textarea')
  if (textareas.length === 1) return textareas[0]
  const matches = textareas.filter(control => /\b(post body|body|description|post content)\b/i.test(
    (control.name + ' ' + control.label).replace(/[_-]/g, ' '),
  ))
  return matches.length === 1 ? matches[0] : undefined
}

function postLocationField(controls: TemplateControl[]) {
  const fields = controls.filter(field => field.type === 'text' &&
    ([field.label, field.group].some(label => /^your location(?: required)?$/i.test(label)) ||
      /^(?:your location|post location|location)$/.test(field.name.toLowerCase().replace(/[^a-z]+/g, ' ').trim())))
  return fields.length === 1 ? fields[0] : undefined
}

// This function also runs in the tab. It only reads links on the account's template list.
export async function accountTemplates(fresh: boolean): Promise<ExistingTemplate[]> {
  if (location.origin !== 'https://skipthegames.com' || !/^\/account\/all_templates\/?$/.test(location.pathname)) return []
  let page = document
  if (fresh) {
    const response = await fetch(location.href, { cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(5000) })
    if (!response.ok) return []
    page = new DOMParser().parseFromString(await response.text(), 'text/html')
  }
  return [...page.querySelectorAll('tr')].flatMap(row => {
    const links = [...row.querySelectorAll<HTMLAnchorElement>('a[href]')]
    const own = links.map(link => ({ link, url: new URL(link.getAttribute('href')!, location.href) }))
      .filter(({ url }) => url.origin === location.origin && url.pathname.startsWith('/account/'))
    const preview = own.find(({ url }) => /^\/account\/create_your_post\/post\/?$/.test(url.pathname) && /^\d+$/.test(url.searchParams.get('template_id') ?? ''))
    if (!preview) return []
    const label = preview.link.textContent?.trim() ?? ''
    const title = !label || /(?:…|\.\.\.)$/.test(label) ? preview.link.title.trim() || label : label
    if (!title) return []
    const edit = own.find(({ link }) => link.textContent?.trim().toLowerCase() === 'edit')
    return [{ title, edit: edit?.url.href, id: Number(preview.url.searchParams.get('template_id')) }]
  })
}

export function findTemplate(templates: ExistingTemplate[], name: string, city: string) {
  function words(value: string) {
    return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  }
  const model = words(name)
  const cityWords = words(city).join(' ')
  const contains = (title: string, phrase: string) => (' ' + words(title).join(' ') + ' ').includes(' ' + phrase + ' ')
  const [givenName] = model
  const candidates = givenName ? templates.filter(item => contains(postingTitleName(item.title) ?? item.title, givenName)) : []
  candidates.sort((left, right) => right.id - left.id)
  return {
    matching: cityWords ? candidates.find(item => contains(item.title, cityWords)) : undefined,
    source: candidates.find(item => item.edit),
  }
}

type FormRequest = { mode: 'read' } | { mode: 'inspect' } |
  { mode: 'removeLocations'; cities: string[]; category?: never } |
  { mode: 'location'; category?: string; cities: PostingCity[]; limit?: number; keepCities?: string[] } |
  { mode: 'fill'; fields: TemplateWrite[]; category?: string; title: string; body: { key: string; text: string; html: string } }
type FormResult = { error?: string; draft?: Draft; controls?: TemplateControl[]; needsReview?: string[];
  postingCities?: string[]; availableCities?: string[] }

// Read the existing edit page and fill only a separate Create template page.
// This code runs in the page so it can read and update the active rich text editor.
export async function templateForm(request: FormRequest): Promise<FormResult> {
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
  const title = [...document.querySelectorAll<HTMLInputElement>('input')]
    .find(input => input.type === 'text' && visible(input) && (/make it descriptive|title of your post/i.test(input.placeholder) ||
      /(?:^|[_\[\-])title(?:$|\]|[_\-])/i.test(input.name)))
  const form = title?.form
  if (!title || !form || !Array.from(form.elements).some(control => control instanceof HTMLTextAreaElement)) {
    return fail('Could not verify the title and body fields on the template form.')
  }
  const params = new URLSearchParams(location.search)
  const end = findAction(request.mode === 'read' ? 'save changes' : 'create template')
  if (request.mode === 'read' && !end && !/^\d+$/.test(params.get('template_id') ?? '')) {
    return fail('Could not verify that the existing template editor opened.')
  }
  if (request.mode !== 'read' && (location.pathname.replace(/\/$/, '') !== '/account/create_your_post' ||
    params.get('new') !== 'true' || params.has('template_id') || findAction('save changes') || !end)) {
    return fail('Skipthegames did not open a new template draft. No fields were changed.')
  }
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
  const precedes = (first: Node, last: Node) => Boolean(first.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING)
  const beforeTitle = (el: HTMLElement) => precedes(el, title)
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
  // The category and city selectors precede the details form on this page.
  const category = [...document.querySelectorAll<HTMLSelectElement>('select')]
    .find(element => element.form !== form && beforeTitle(element) && element.getClientRects().length)
  if (request.mode === 'read') {
    const headingText = (element: Element) => normalize(element.textContent ?? '').replace(/^[^\p{L}\p{N}]+/u, '')
    const pictureHeading = [...document.querySelectorAll<HTMLElement>('h1, h2, h3, h4, legend, div, span, p, label, a')]
      .filter(element => visible(element) && headingText(element) === 'your pictures').at(-1)
    const afterPictures = pictureHeading && [...document.querySelectorAll<HTMLElement>('h1, h2, h3, h4, legend, div, span, p, label, a')]
      .find(element => precedes(pictureHeading, element) && visible(element) &&
        /^(?:nice-to-have info\b|service details\b|privacy and legal\b)/.test(headingText(element)))
    const isPhoto = (img: HTMLImageElement) => visible(img) && img.naturalWidth >= 48 && img.naturalHeight >= 48 && img.currentSrc
    const sectionImgs = pictureHeading && (afterPictures || end) ? [...document.images].filter(img =>
      precedes(pictureHeading, img) && precedes(img, (afterPictures ?? end)!) && isPhoto(img)).map(img => img.currentSrc) : []
    const sectionBgUrls = !sectionImgs.length && pictureHeading && (afterPictures || end)
      ? [...document.querySelectorAll<HTMLElement>('div, span, a, figure, li')].flatMap(el => {
          if (!visible(el) || !precedes(pictureHeading, el) || !precedes(el, (afterPictures ?? end)!)) return []
          const bg = getComputedStyle(el).backgroundImage
          const match = /url\(["']?(https?:\/\/[^"')]+)["']?\)/i.exec(bg)
          return match?.[1] ? [match[1]] : []
        })
      : []
    const panel44Photos = [...document.querySelectorAll<HTMLImageElement>('#panel44 img.preview')]
      .filter(isPhoto).map(img => img.currentSrc)
    const sectionPhotos = panel44Photos.length ? panel44Photos : sectionImgs.length ? sectionImgs : sectionBgUrls
    const photoUrls = sectionPhotos.length ? sectionPhotos : [...document.querySelectorAll<HTMLInputElement>('input[type=file]')].flatMap(input => {
      let parent = input.parentElement
      for (let depth = 0; parent && depth < 5; depth++, parent = parent.parentElement) {
        if (parent === document.body || parent === form) break
        const photos = [...parent.querySelectorAll('img')].filter(isPhoto)
        if (photos.length) return photos.map(img => img.currentSrc)
      }
      return []
    })
    return { draft: { title: title.value, photoUrls: [...new Set(photoUrls)], category: category?.selectedOptions[0]?.textContent?.trim(), fields: descriptions.map(description => {
      const control = controls.get(description.key)!
      return { ...description, value: read(control),
        checked: control instanceof HTMLInputElement && ['checkbox', 'radio'].includes(control.type) ? control.checked : undefined,
        selectedLabel: control instanceof HTMLSelectElement ? control.selectedOptions[0]?.textContent?.trim() : undefined }
    }) } }
  }
  if (request.mode === 'inspect') return { controls: descriptions }
  const change = (element: HTMLElement) => {
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const categoryName = request.category
  if (request.mode === 'location' && category && categoryName && category.selectedOptions[0]?.textContent?.trim() !== categoryName) {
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
  function cityOption(options: HTMLOptionElement[], city: string) {
    const matches = options.filter(option => exact(option.textContent ?? '', city))
    if (matches.length === 1) return matches[0]
    const qualified = options.filter(option => exact(withoutQualifier(option.textContent ?? ''), withoutQualifier(city)))
    return qualified.length === 1 ? qualified[0] : undefined
  }
  function displayedCity(city: string) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement
      if (parent && beforeTitle(parent) && !parent.closest('select, script, style, a, button') &&
        visible(parent) && exact(withoutQualifier(node.textContent ?? ''), withoutQualifier(city))) return parent
    }
    return false
  }
  if (request.mode === 'removeLocations') {
    const targets = request.cities.map(city => {
      const label = displayedCity(city)
      const removals = links('remove city')
      return label ? removals[removals.filter(link => precedes(link, label)).length] : undefined
    })
    if (targets.some(target => !target) || new Set(targets).size !== targets.length) return fail('Could not identify the city rows to move.')
    for (const city of request.cities) {
      const label = displayedCity(city)
      const removals = links('remove city')
      if (!label) continue
      removals[removals.filter(link => precedes(link, label)).length]?.click()
      if (!await waitFor(() => displayedCity(city) ? undefined : true, 3000)) return fail('The site did not remove ' + city + '.')
    }
    return {}
  }
  const [primary, ...nearby] = request.cities
  if (!primary) return { postingCities: [] }
  const limit = request.limit ?? 4
  let availableCities: string[] | undefined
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
    if (picker && primary && exact(place.region, primary.region)) {
      availableCities = picker.options.map(option => option.textContent?.trim() ?? '').filter(Boolean)
    }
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
  if (!displayedCity(primary.city)) {
    if (request.keepCities) return { postingCities: [] }
    links('change city')[0]?.click()
    if (!await choose(primary)) return { postingCities: [] }
  }
  // Keep the confirmed primary row and replace the draft's inherited defaults.
  if (!request.keepCities) {
    const removals = links('remove city')
    const primaryLabel = displayedCity(primary.city)
    const primaryIndex = primaryLabel ? removals.filter(link => precedes(link, primaryLabel)).length : -1
    if (removals.length > 1 && (primaryIndex < 0 || primaryIndex >= removals.length)) return { postingCities: [primary.city] }
    for (let i = removals.length - 1; i >= 0; i--) {
      if (i === primaryIndex) continue
      const count = links('remove city').length
      links('remove city')[i]?.click()
      if (!await waitFor(() => links('remove city').length < count ? true : undefined, 3000)) return { postingCities: [primary.city] }
    }
  }
  const selected = [primary.city, ...(request.keepCities ?? []).filter(city => !exact(city, primary.city) && displayedCity(city))]
  for (const place of nearby) {
    if (selected.length >= limit) break
    if (selected.some(city => exact(city, place.city))) continue
    if (!openNearbyPicker(place)) break
    if (await choose(place)) selected.push(place.city)
  }
  if (!request.keepCities && selected.length < limit && !availableCities && openNearbyPicker(primary)) await cityPicker(primary)
  return { postingCities: selected, availableCities }
}

async function openTemplatePage(url: string, active = true) {
  const tab = await chrome.tabs.create({ url, active })
  if (tab.id === undefined) throw new Error('Could not open the Skipthegames tab.')
  await waitForApprovedPage(tab.id, url, sameTemplatePage)
  return tab.id
}

export async function loadAccountTemplates(fresh = false) {
  const tabId = await openTemplatePage(listUrl, false)
  try {
    const [list] = await chrome.scripting.executeScript({ target: { tabId }, func: accountTemplates, args: [fresh] })
    if (!list?.result?.length) throw new Error('No templates were found in the signed-in account.')
    return list.result
  } finally {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined)
    if (tab?.url === listUrl && !tab.active) await chrome.tabs.remove(tabId).catch(() => undefined)
  }
}

async function inspect(tabId: number, request: FormRequest) {
  const deadline = Date.now() + 8000
  let error: string | undefined
  do {
    const [inspection] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: templateForm, args: [request] })
    if (inspection?.result && !inspection.result.error) return inspection.result
    error = inspection?.result?.error
    await new Promise(resolve => setTimeout(resolve, 350))
  } while (Date.now() < deadline)
  throw new Error(error || 'Could not read the Skipthegames form.')
}

export async function removeDraftLocations(tabId: number, cities: string[]) {
  await navigator.locks.request(templateEditorLock, async () => {
    await chrome.tabs.update(tabId, { active: true })
    const [result] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: templateForm,
      args: [{ mode: 'removeLocations', cities }] })
    if (!result?.result || result.result.error) throw new Error(result?.result?.error || 'Could not update Template 1.')
  })
}

async function readSourceDraft(tabId: number, expectedTitle: string) {
  const read = await inspect(tabId, { mode: 'read' })
  if (!read.draft) throw new Error('Could not read the existing template.')
  const cleanTitle = (value: string) => value.trim().replace(/\s+/g, ' ').normalize('NFC')
  if (cleanTitle(read.draft.title) !== cleanTitle(expectedTitle)) throw new Error('The edit page title differs from the selected template.')
  return read.draft
}

export async function readModelTemplateSource(templates: ExistingTemplate[], model: { name: string }, city: string,
  files: File[] = [], savedIds?: ReadonlySet<number>): Promise<ModelTemplateSource> {
  function select(available: ExistingTemplate[]) {
    const { matching, source } = findTemplate(available, model.name, city)
    return matching?.edit ? matching : source
  }
  const reference = select(templates.filter(template => !savedIds?.has(template.id))) ?? select(templates)
  const edit = reference?.edit
  if (!edit) throw new Error('No editable template matched ' + model.name + '.')
  const modelName = model.name.split(/\s+from\s+/i)[0].trim()
  const name = reference.title.toLowerCase().includes(modelName.toLowerCase()) ? modelName : modelName.split(/\s+/)[0] ?? modelName
  const { tabId, draft, sourceBody } = await navigator.locks.request(templateEditorLock, async () => {
    const tabId = await openTemplatePage(edit)
    let draft = await readSourceDraft(tabId, reference.title)
    let sourceBody = templateBody(draft.fields)
    const deadline = Date.now() + 5000
    while (!sourceBody?.value.trim() && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 350))
      draft = await readSourceDraft(tabId, reference.title)
      sourceBody = templateBody(draft.fields)
    }
    if (!sourceBody) throw new Error('Could not identify a single reference post body.')
    return { tabId, draft, sourceBody }
  })
  const targetWord = (name.toLowerCase().split(/[^\p{L}]+/u).find(Boolean) ?? '')
  const folders = new Map<string, { candidates: File[]; privates: File[] }>()
  const prefixFolders = new Map<string, { candidates: File[]; privates: File[] }>()
  const isImageFile = (file: File) => file.type.startsWith('image/') || /\.(?:jpe?g|png|webp|gif|bmp)$/i.test(file.name)
  for (const file of files) {
    const parts = file.webkitRelativePath.split('/').filter(Boolean)
    if (parts.length < 2 || !isImageFile(file) || file.size > 10_000_000) continue
    const folder = parts.length >= 3 ? parts[1]! : parts[0]!
    const inner = parts.length >= 3 ? parts.slice(2) : parts.slice(1)
    if (!inner.length) continue
    const folderWord = folder.toLowerCase().split(/[^\p{L}]+/u).find(Boolean) ?? ''
    if (!folderWord || !targetWord) continue
    const bucket = folderWord === targetWord ? folders :
      Math.min(folderWord.length, targetWord.length) >= 3 && (folderWord.startsWith(targetWord) || targetWord.startsWith(folderWord))
        ? prefixFolders : undefined
    if (!bucket) continue
    const entry = bucket.get(folder) ?? { candidates: [], privates: [] }
    if (inner.some(isPrivateDocPath)) entry.privates.push(file)
    else entry.candidates.push(file)
    bucket.set(folder, entry)
  }
  const chosenFolder = folders.size === 1 ? [...folders.values()][0]! :
    folders.size === 0 && prefixFolders.size === 1 ? [...prefixFolders.values()][0]! : undefined
  const selected = chosenFolder
    ? await selectBlurredModelPhotos(chosenFolder.candidates, chosenFolder.privates, 3)
    : { photos: [], skippedNoFace: [], blurErrors: [], totalClusters: 0 }
  return {
    tabId, name, draft, bodyKey: sourceBody.key, referenceBody: readReferenceBody(sourceBody.value),
    photos: selected.photos,
    photoSummary: {
      hasFolder: files.length > 0,
      folderMatched: Boolean(chosenFolder),
      candidateCount: chosenFolder?.candidates.length ?? 0,
      skippedNoFace: selected.skippedNoFace,
      blurErrors: selected.blurErrors,
    },
  }
}

export function formatPhotoAttachmentStatus(source: Pick<ModelTemplateSource, 'name' | 'photos' | 'photoSummary'>,
  result?: AttachPhotoResult) {
  if (!source.photoSummary.hasFolder) return ' No Model pics folder was selected.'
  if (!source.photoSummary.folderMatched) return ` No matching subfolder for ${source.name} was found in the selected folder.`
  if (!source.photoSummary.candidateCount) return ` No usable photos were found in ${source.name}’s folder.`
  if (!result) return ' Review the photo fields before saving.'
  const parts = [` Uploaded ${result.attached} blurred photos (${source.photos.length} selected from ${source.name}’s folder).`]
  const errors = [...new Set([...source.photoSummary.blurErrors, ...result.blurErrors])]
  if (errors.length) parts.push(` Face detector error: ${errors.join('; ')}.`)
  const skipped = [...new Set([...source.photoSummary.skippedNoFace, ...result.skippedNoFace])]
  if (!result.attached && skipped.length) {
    parts.push(` Skipped ${skipped.length} without a detectable face (${skipped.join(', ')}).`)
  }
  if (result.attachFailed) parts.push(` ${result.attachFailed} photo(s) were rejected by the site’s upload form.`)
  return parts.join('')
}

export async function prepareModelTemplate(source: ModelTemplateSource, schedule: { date: string; timezone: string; titleIndex: number },
  geography: { cities: PostingCity[]; note?: string }, options: PostingCityOptions,
  openings: { read: () => readonly string[]; reserve: (pattern: string) => void }) {
  const { name, referenceBody, tabId: sourceTab } = source
  const { limit = 4 } = options
  const primary = geography.cities[0]
  if (!primary) throw new Error(geography.note || 'Could not resolve the primary posting city.')
  const city = primary.city.replace(/\s*\([^)]*\)\s*$/, '').trim()
  let draft = source.draft
  const reference = { name, city, ...schedule, title: draft.title, body: referenceBody }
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
  const { draftTab, postingCity } = await navigator.locks.request(templateEditorLock, async () => {
    const draftTab = await openTemplatePage(createUrl)
    const postingCity = await inspect(draftTab, { mode: 'location', category: draft.category, cities: geography.cities, limit })
    return { draftTab, postingCity }
  })
  let selected = postingCity.postingCities ?? []
  if (!selected.some(value => postingCityKey(value) === postingCityKey(city))) {
    throw new Error('Skipthegames did not confirm ' + city + ' as the primary posting location.')
  }
  let replacements: PostingCity[] = []
  let replacementNote = ''
  if (selected.length < limit && postingCity.availableCities?.length) {
    try {
      replacements = await resolveAvailablePostingCities(primary, schedule.timezone, postingCity.availableCities, selected, options)
      if (replacements.length) {
        const retry = await navigator.locks.request(templateEditorLock, async () => {
          await chrome.tabs.update(draftTab, { active: true })
          return inspect(draftTab, { mode: 'location', category: draft.category,
            cities: [primary, ...replacements], keepCities: selected, limit })
        })
        selected = retry.postingCities ?? selected
      }
    } catch (error) {
      replacementNote = ' Could not confirm replacement cities. ' + (error instanceof Error ? error.message : String(error))
    }
  }
  const controls = await navigator.locks.request(templateEditorLock, async () => {
    await chrome.tabs.update(draftTab, { active: true })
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
    return inspection.controls
  })
  const draftBody = templateBody(controls)
  if (!draftBody) throw new Error('Could not identify a single destination post body.')
  const otherFields = draft.fields.filter(field => field.key !== source.bodyKey)
  const draftLocation = postLocationField(controls)
  const sourceLocation = draftLocation ? postLocationField(otherFields) : undefined
  const plan = await mapTemplateFields(otherFields.filter(field => field.key !== sourceLocation?.key),
    controls.filter(field => field.key !== draftBody.key && field.key !== draftLocation?.key))
  if (draftLocation) plan.writes.push({ key: draftLocation.key, value: city, label: 'Your location' })
  const { fill, photoResult } = await navigator.locks.request(templateEditorLock, async () => {
    await chrome.tabs.update(draftTab, { active: true })
    const [fill] = await chrome.scripting.executeScript({
      target: { tabId: draftTab }, world: 'MAIN', func: templateForm,
      args: [{ mode: 'fill', fields: plan.writes, category: draft.category, title: copy.title,
        body: { key: draftBody.key, text: copy.body, html: postingBodyHtml(copy.body) } }],
    })
    if (!fill?.result || fill.result.error) throw new Error(fill?.result?.error || 'Could not fill the new template.')
    const photoResult = source.photos.length
      ? await attachTemplatePhotos(draftTab, source.photos).catch(() => undefined)
      : { attached: 0, skippedNoFace: [], blurErrors: [], attachFailed: 0 }
    return { fill: fill.result, photoResult }
  })
  const photoStatus = formatPhotoAttachmentStatus(source, photoResult)
  const photoBadge = photoStatus.trim()
  const location = ' Set ' + selected.length + ' of ' + limit + ' posting locations.' +
    (selected.length < limit ? ' Review the remaining posting locations.' : '')
  const issues = [...new Set([...plan.unresolved, ...(fill.needsReview ?? [])])]
  const fields = ' Mapped ' + plan.writes.length + ' of ' + otherFields.length + ' other source fields.' +
    (issues.length ? ' Review these fields: ' + issues.join(', ') + '.' : ' Verified all mapped values.')
  const ai = plan.aiError ? ' Ollama could not review uncertain fields: ' + plan.aiError : plan.aiMatches ? ' Ollama matched ' + plan.aiMatches + ' additional fields.' : ''
  const openingReview = copy.openingNeedsReview ? ' Review the opening. Its wording is similar to another draft in this batch.' : ''
  const copyStatus = copy.openingFromReference ? 'The opening uses a detail from the original template. All original rates, contacts, and conditions were kept.' :
    copy.protectedSource ? 'Ollama wrote the opening. All original rates, contacts, and conditions were kept.' : 'Ollama reviewed the new body.'
  const selectedKeys = new Set(selected.map(postingCityKey))
  const sites = new Map([...geography.cities, ...replacements].map(place => [postingCityKey(place.city), place]))
  const cities = [...sites].map(([key, place]) => ({ ...place, added: selectedKeys.has(key),
    unavailable: !selectedKeys.has(key) && place.region === primary.region && Boolean(postingCity.availableCities?.length) &&
      !postingCity.availableCities?.some(label => postingCityKey(label) === key) }))
  return { tabId: draftTab, city, cities, photoBadge, openingPattern,
    copy: { sourceTitle: draft.title, sourceBody: referenceBody, title: copy.title, body: copy.body },
    message: copyStatus + location + fields + ai +
    (geography.note && selected.length < limit ? ' ' + geography.note : '') + replacementNote + openingReview + photoStatus }
}
