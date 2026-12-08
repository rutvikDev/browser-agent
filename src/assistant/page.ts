export type PageAction = {
  key: number; label: string; kind: 'open' | 'next' | 'submit'; owner: number; destination: string; filenameOnly?: boolean
}

// Runs in the isolated world. Only actions identified on the current page can be selected.
export function pageControls(expectedUrl: string, chosen?: PageAction | null, submittingDraft = false) {
  if (location.href !== expectedUrl) return { error: 'The page changed before the action.' }
  const controls: HTMLElement[] = []
  const actions: PageAction[] = []
  const filenameOnlyForms = [...document.forms].flatMap((form, owner) => form.getAttribute('method')?.toLowerCase() === 'get' ? [owner] : [])
  const context = [...document.querySelectorAll<HTMLElement>('h1,h2,h3,legend,[role=heading]')].filter(el => el.getClientRects().length).slice(0, 20).map(el => el.innerText.trim().slice(0, 160))
  const receipt = /^(?:(?:your |the )?(?:profile|form|post|application|request|response|entry|demo)\s+(?:has been |was )?(?:submitted|published|posted|received|recorded|saved)\b|successfully (?:submitted|published|posted)\b|thank you for (?:your submission|submitting)\b)/i
  const negative = /\b(?:not|failed|unsuccessful|error|saved locally|saved as (?:a )?draft)\b|\?/i
  const notices = [...document.querySelectorAll<HTMLElement>('[role=status],[role=alert],output,#result')].filter(el => el.getClientRects().length && !el.closest('[contenteditable]')).map(el => el.innerText)
  if (!document.querySelector('form,textarea,[contenteditable=true]')) notices.push(document.body.innerText)
  const resultHeadings = [...document.querySelectorAll<HTMLElement>(':is([id^="result" i], [id$="result" i], [id$="confirmation" i], [id^="output" i]) :is(h1,h2,h3,[role=heading])')]
    .filter(el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible' && !el.closest('[contenteditable]')).map(el => el.innerText.trim())
  const previewHeading = /\bpreview\b|^submitted\b.+\b(?:data|details)$/i
  const capturedSubmission = /\bcaptured\s+\((?:test|demo) submission\)$/i
  const statusReceipt = notices.flatMap(text => text.split('\n')).map(line => line.trim()).find(line => receipt.test(line) && !negative.test(line))
  const headingReceipt = resultHeadings.find(line => !negative.test(line) && (receipt.test(line) ||
    /\((?:submitted|published|posted|received|recorded|saved)\)$/i.test(line) || /^submitted\b.+\b(?:data|details)$/i.test(line) || capturedSubmission.test(line)))
  const confirmationText = (statusReceipt ?? headingReceipt ?? '').slice(0, 280)
  // Some forms show a submission preview while they are still saving and rendering the new record.
  const confirmationIsPreview = !statusReceipt && Boolean(headingReceipt && (previewHeading.test(headingReceipt) || capturedSubmission.test(headingReceipt)))
  const recentSubmissions = [...document.querySelectorAll<HTMLElement>('section[aria-label], [role=region][aria-label]')]
    .filter(region => /^(?:recent|last) (?:uploaded|submitted|published|posted|saved)\b/i.test(region.getAttribute('aria-label') ?? ''))
    .flatMap(region => [...region.querySelectorAll<HTMLElement>('article, [role=listitem]')])
    .filter(entry => entry.getClientRects().length && getComputedStyle(entry).visibility === 'visible')
    .slice(0, 3).map(entry => entry.innerText.trim().slice(0, 500)).filter(Boolean)
  const pending = [...document.querySelectorAll<HTMLElement>('[aria-busy="true"]')].some(el => el.getClientRects().length > 0)
  for (const el of document.querySelectorAll<HTMLElement>('button, input[type=submit], a[href], [role=button]')) {
    if (el.closest('[inert]') || !el.getClientRects().length || getComputedStyle(el).visibility !== 'visible') continue
    const label = (el.getAttribute('aria-label') || (el instanceof HTMLInputElement ? el.value : el.innerText) || '').trim()
    const native = el instanceof HTMLButtonElement || el instanceof HTMLInputElement ? el : undefined
    const form = native?.form ?? el.closest('form')
    const link = el instanceof HTMLAnchorElement
    const owner = form ? [...document.forms].indexOf(form) : -1
    const endpoint = link ? el.href : native?.getAttribute('formaction') || form?.action || location.href
    let destination: URL
    try { destination = new URL(endpoint, document.baseURI) } catch { continue }
    if (destination.origin !== location.origin || (link && el.target && el.target !== '_self') || (native?.formTarget || form?.target || '_self') !== '_self') continue
    const filenameOnly = (native?.getAttribute('formmethod') ?? form?.getAttribute('method'))?.toLowerCase() === 'get'
    const allowBlankPassword = submittingDraft && filenameOnly && native?.type === 'submit'
    const credentials = form && [...form.elements].some(element => element instanceof HTMLInputElement && (
      /(?:^|\s)cc-/i.test(element.autocomplete) ||
      (element.type === 'password' && (!allowBlankPassword || element.required || element.value !== ''))
    ))
    let kind: PageAction['kind']
    if (!label || /\b(delete|remove|discard|unsubscribe|purchase|buy|pay|order|checkout|transfer|logout|sign out|password)\b/i.test(label) || credentials) continue
    if (link && (/^(?:create|add|start|new|write|compose|open|edit)\b.{0,35}\b(?:profile|post|listing|application|form)\b/i.test(label) || /^get started$/i.test(label))) kind = 'open'
    else if (!link && /^(?:next(?: step)?|continue|review)(?: (?:to )?(?:profile|post|application|details|photos|review))?[\s›→»]*$/i.test(label)) kind = 'next'
    else if (!link && /^(?:submit|publish|post|send|upload|save|apply|register)(?:\s+(?:my |your |the )?(?:casting |performer )?(?:profile|post|listing|application|request|response|demo|form|intake|photos?|now))?[.!]?$/i.test(label)) kind = 'submit'
    else if (!link && !form && /^(?:create|new|compose|write) (?:a )?(?:post|profile)$/i.test(label)) kind = 'open'
    else if (form && native?.type === 'submit') kind = 'submit'
    else continue
    actions.push({ key: controls.length, label, kind, owner, destination: destination.href, filenameOnly })
    controls.push(el)
  }
  if (chosen) {
    const current = actions[chosen.key]
    if (!current || current.kind !== chosen.kind || current.owner !== chosen.owner || current.label !== chosen.label || current.destination !== chosen.destination || current.filenameOnly !== chosen.filenameOnly || pending) return { error: 'The page action changed or is still busy. Check the open tab.' }
    if (controls[chosen.key].matches(':disabled') || controls[chosen.key].closest('[aria-disabled=true]')) return { error: 'The website has not enabled this action. Check the open tab.' }
    const form = current.owner < 0 ? undefined : document.forms[current.owner]
    if (form && !form.checkValidity()) return { error: 'The form still contains missing or invalid information.' }
    controls[chosen.key].click()
  }
  return { actions, confirmationText, confirmationIsPreview, recentSubmissions, pending, context, filenameOnlyForms }
}
