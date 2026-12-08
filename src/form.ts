import type { TemplateField } from './data'
import type { ImageTransferScope, ImageWrite } from './attachments'

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
type Option = { label: string; value: string }
type FieldGroup = { kind: 'native'; controls: Control[] } | { kind: 'google-radio'; group: HTMLElement; options: HTMLElement[] } | { kind: 'editor'; group: HTMLElement }
export type PageField = {
  key: number; label: string; name: string; id: string; kind: string; required: boolean
  options: Option[]; filled: boolean; valid: boolean; supported: boolean
  upload?: { accept: string; multiple: boolean }
  owner?: number
}
export type Write = { key: number; value: string; wasFilled: boolean }
export type ExpectedEntry = { writes: Write[]; images: { key: number; names: string[] }[] }
type Request = { url: string; signature?: string; writes?: Write[]; images?: ImageWrite[]; transferId?: string; agent?: boolean; expected?: ExpectedEntry }

// Chrome serializes this function into the target document. Keep runtime dependencies inside it.
export async function inspectForm(request: Request) {
  try {
    return await run()
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }

  async function run() {
    if (location.href !== request.url) throw new Error('The tab navigated away from the configured URL.')
    const googleForm = location.origin === 'https://docs.google.com' && /^\/forms\/(?:u\/\d+\/)?d\/(?:e\/)?[\w-]+\/viewform\/?$/.test(location.pathname)
    const candidates = [...document.querySelectorAll<Control>('input, textarea, select')].filter(control => {
      if (control.matches(':disabled, [readonly]') || control.closest('[inert]')) return false
      if (['hidden', 'submit', 'reset', 'button', 'image'].includes(control.type)) return false
      if (googleForm && control.closest('[role="radiogroup"]')) return false
      return isVisible(control)
    })
    const types = ['text', 'email', 'tel', 'url', 'search', 'number', 'date', 'time', 'datetime-local', 'textarea', 'select-one', 'checkbox', 'radio']
    const sensitive = /(?:^|\s)(?:username|current-password|new-password|one-time-code|webauthn|cc-\S+)(?:\s|$)/i
    const groups: Control[][] = []
    for (const control of candidates) {
      const group = control.type === 'radio' && control.name && groups.find(([first]) =>
        first.type === 'radio' && first.name === control.name && first.form === control.form)
      if (group) group.push(control)
      else groups.push([control])
    }

    function isVisible(control: HTMLElement) {
      return control.getClientRects().length > 0 && getComputedStyle(control).visibility === 'visible'
    }

    function questionHeading(control: HTMLElement) {
      return googleForm ? control.closest('[role="listitem"]')?.querySelector<HTMLElement>('[role="heading"]') : undefined
    }

    function questionLabel(heading?: HTMLElement | null) {
      if (!heading) return ''
      const copy = heading.cloneNode(true) as HTMLElement
      copy.querySelectorAll('[aria-label="Required question"]').forEach(marker => marker.remove())
      return (copy.textContent ?? '').replace(/\s*\*\s*$/, '').trim()
    }

    function labelOf(control: Control) {
      return control.getAttribute('aria-label') || control.getAttribute('aria-labelledby')?.split(/\s+/)
        .map(id => document.getElementById(id)?.textContent?.trim()).filter(Boolean).join(' ') ||
        [...(control.labels ?? [])].map(label => {
          const copy = label.cloneNode(true) as HTMLLabelElement
          copy.querySelectorAll('input, select, textarea, button').forEach(element => element.remove())
          return copy.textContent?.trim()
        }).join(' ') ||
        control.getAttribute('placeholder') || control.name || control.id || 'Unnamed field'
    }

    function describeNative(controls: Control[], key: number): PageField {
      const [first] = controls
      const kind = first.type
      const options = first instanceof HTMLSelectElement && !first.multiple
        ? [...first.options].filter(option => option.value && !option.matches(':disabled'))
          .map(option => ({ label: option.label.trim(), value: option.value }))
        : kind === 'radio' ? controls.map(control => ({ label: labelOf(control), value: control.value })) : []
      const checkable = kind === 'radio' || kind === 'checkbox'
      const heading = questionHeading(first)
      const label = questionLabel(heading) || (kind === 'radio' && first.closest('fieldset')?.querySelector(':scope > legend')?.textContent?.trim()) || labelOf(first)
      const protectedField = sensitive.test(first.getAttribute('autocomplete') ?? '') ||
        /password|passcode|captcha|(?:^|[_ -])otp(?:$|[_ -])|security code/i.test(`${first.name} ${first.id} ${label}`)
      const fileInput = first instanceof HTMLInputElement && kind === 'file' ? first : undefined
      return {
        key, label, name: first.name, id: first.id || heading?.id || '', kind, options,
        required: controls.some(control => control.required || control.getAttribute('aria-required') === 'true'),
        filled: fileInput ? Boolean(fileInput.files?.length) : checkable ? controls.some(control => (control as HTMLInputElement).checked) : Boolean(first.value.trim()),
        valid: controls.every(control => control.validity.valid),
        supported: types.includes(kind) && !protectedField,
        ...(fileInput && !protectedField ? { upload: { accept: fileInput.accept, multiple: fileInput.multiple } } : {}),
      }
    }

    function radioOption(radio: HTMLElement): Option | undefined {
      const label = radio.getAttribute('aria-label')?.trim()
      const value = radio.getAttribute('data-value')
      if (label && value && value !== '__other_option__' && radio.getAttribute('aria-disabled') !== 'true') return { label, value }
    }

    const fieldGroups: FieldGroup[] = groups.map(controls => ({ kind: 'native', controls }))
    if (request.agent) {
      document.querySelectorAll<HTMLElement>('[contenteditable]').forEach(group => {
        if (group.isContentEditable && !group.parentElement?.isContentEditable && isVisible(group) && !group.closest('[inert], [aria-disabled="true"]')) fieldGroups.push({ kind: 'editor', group })
      })
    }
    if (googleForm) {
      document.querySelectorAll<HTMLElement>('[role="radiogroup"]').forEach(group => {
        if (!questionHeading(group) || !isVisible(group)) return
        const options = [...group.querySelectorAll<HTMLElement>('[role="radio"]')].filter(isVisible)
        if (options.length) fieldGroups.push({ kind: 'google-radio', group, options })
      })
    }
    const firstElement = (fieldGroup: FieldGroup) => fieldGroup.kind === 'native' ? fieldGroup.controls[0] : fieldGroup.group
    fieldGroups.sort((left, right) => firstElement(left).compareDocumentPosition(firstElement(right)) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)

    function describeField(fieldGroup: FieldGroup, key: number): PageField {
      if (fieldGroup.kind === 'native') return describeNative(fieldGroup.controls, key)
      if (fieldGroup.kind === 'editor') {
        const el = fieldGroup.group
        const labelled = el.getAttribute('aria-labelledby')?.split(/\s+/).map(id => document.getElementById(id)?.textContent?.trim()).filter(Boolean).join(' ')
        const label = el.getAttribute('aria-label') || labelled || el.dataset.placeholder || el.getAttribute('aria-placeholder') || el.id || 'Rich text editor'
        return { key, label, name: '', id: el.id, kind: 'editor', options: [], filled: Boolean(el.innerText.trim()), required: el.getAttribute('aria-required') === 'true', valid: el.getAttribute('aria-invalid') !== 'true', supported: !/password|passcode|captcha|security code/i.test(label) }
      }
      const { group, options: radios } = fieldGroup
      const heading = questionHeading(group)
      const options = radios.flatMap(radio => radioOption(radio) ?? [])
      const label = questionLabel(heading) || 'Multiple choice'
      return {
        key, label, name: '', id: group.id || heading?.id || '', kind: 'radio', options,
        required: group.getAttribute('aria-required') === 'true',
        filled: radios.some(radio => radio.getAttribute('aria-checked') === 'true'),
        valid: group.getAttribute('aria-invalid') !== 'true',
        supported: options.length > 0 && group.getAttribute('aria-disabled') !== 'true',
      }
    }

    function snapshot() {
      return fieldGroups.map((group, key) => {
        const field = describeField(group, key)
        if (request.agent) {
          const form = group.kind === 'native' ? group.controls[0].form : group.group.closest('form')
          field.owner = form ? [...document.forms].indexOf(form) : -1
        }
        return field
      })
    }
    const fields = snapshot()
    const signature = JSON.stringify(fields.map(({ filled: _filled, valid: _valid, ...shape }) => shape))
    if (request.expected) {
      if (signature !== request.signature) throw new Error('The form changed during verification.')
      for (const { key, value } of request.expected.writes) {
        const group = fieldGroups[key]
        let actual: string | undefined
        if (group?.kind === 'editor') actual = group.group.innerText
        else if (group?.kind === 'google-radio') actual = group.options.find(radio => radio.getAttribute('aria-checked') === 'true')?.getAttribute('data-value') ?? undefined
        else if (group?.kind === 'native') {
          const control = group.controls[0]
          if (control.type === 'radio') actual = group.controls.find(item => (item as HTMLInputElement).checked)?.value
          else if (control.type === 'checkbox') actual = String((control as HTMLInputElement).checked)
          else actual = control.value
        }
        if (value !== actual) throw new Error('The website changed the value for ' + fields[key].label + '. Check the tab.')
      }
      for (const { key, names } of request.expected.images) {
        const group = fieldGroups[key]
        const control = group?.kind === 'native' ? group.controls[0] : null
        const actual = control instanceof HTMLInputElement ? [...(control.files ?? [])].map(file => file.name) : []
        if (JSON.stringify(names) !== JSON.stringify(actual)) throw new Error('Check the uploaded files for ' + fields[key].label + ' before proceeding.')
      }
    }
    if (!request.writes) return { fields, signature }
    if (request.signature !== signature) throw new Error('The available form fields changed. Run a new scan before filling.')

    function setValue(control: Control, property: 'value' | 'checked', value: string | boolean) {
      const prototype = control instanceof HTMLInputElement ? HTMLInputElement.prototype :
        control instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLSelectElement.prototype
      Object.getOwnPropertyDescriptor(prototype, property)?.set?.call(control, value)
    }

    // Prepare all assignments before changing the page.
    const assignments = request.writes.map(({ key, value, wasFilled }) => {
      const field = fields[key]
      const group = fieldGroups[key]
      if (!field?.supported || !group) throw new Error('A selected field is no longer available.')
      if (field.filled !== wasFilled) throw new Error(`${field.label} changed since review. Review the website and start a new workflow.`)
      if (group.kind === 'editor') return { control: group.group, apply: () => {
        group.group.textContent = value
        group.group.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }))
        group.group.dispatchEvent(new Event('change', { bubbles: true }))
      } }
      if (group.kind === 'google-radio') {
        const radio = group.options.find(option => radioOption(option)?.value === value)
        if (!radio) throw new Error(`Choose an available value for ${field.label}.`)
        return { control: radio, apply: () => selectGoogleRadio(radio, field.label) }
      }
      const [first] = group.controls
      if (field.kind === 'radio' || field.kind === 'select-one') {
        if (!field.options.some(option => option.value === value)) throw new Error(`Choose an available value for ${field.label}.`)
        if (field.kind === 'radio') {
          const radio = group.controls.find(control => control.value === value)!
          return nativeAssignment(radio, 'checked', true)
        }
      }
      if (field.kind === 'checkbox') {
        return nativeAssignment(first, 'checked', value === 'true')
      }
      const probe = first.cloneNode(true) as Control
      probe.value = value
      const tooLong = 'maxLength' in probe && probe.maxLength >= 0 && value.length > probe.maxLength
      const tooShort = 'minLength' in probe && probe.minLength >= 0 && value.length < probe.minLength
      if (probe.value !== value || !probe.validity.valid || tooLong || tooShort) {
        throw new Error(`The value for ${field.label} does not meet the page’s format or limits.`)
      }
      return nativeAssignment(first, 'value', value)
    })

    const transfer = request.transferId && (globalThis as ImageTransferScope).__smartBrowserImages?.get(request.transferId)
    const imageAssignments = (request.images ?? []).map(({ key, files }) => {
      const field = fields[key]
      const group = fieldGroups[key]
      const control = group?.kind === 'native' ? group.controls[0] : undefined
      if (!field?.upload || !(control instanceof HTMLInputElement) || field.filled || (!field.upload.multiple && files.length !== 1)) {
        throw new Error('An image field changed since review. Review the website and start a new workflow.')
      }
      const selection = new DataTransfer()
      for (const id of files) {
        const image = transfer && transfer.files.get(id)
        if (!image || !image.info.type.startsWith('image/') || image.received !== image.info.size) {
          throw new Error(`An image for ${field.label} could not be prepared.`)
        }
        const { name, type, lastModified } = image.info
        selection.items.add(new File(image.parts, name, { type, lastModified }))
      }
      const { accept, multiple } = field.upload
      return { control, apply: () => {
        if (control.matches(':disabled') || !isVisible(control) || control.type !== 'file' || control.accept !== accept || control.multiple !== multiple || control.files?.length) {
          throw new Error(`${field.label} changed while filling. Review the tab for any values already applied.`)
        }
        control.files = selection.files
        if (control.files?.length !== files.length) throw new Error(`The website did not accept the images for ${field.label}.`)
        dispatchUpdates(control)
      } }
    })

    function nativeAssignment(control: Control, property: 'value' | 'checked', value: string | boolean) {
      return { control, apply: () => {
        setValue(control, property, value)
        dispatchUpdates(control)
      } }
    }

    function dispatchUpdates(control: Control) {
      control.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
      control.dispatchEvent(new Event('change', { bubbles: true }))
    }

    async function selectGoogleRadio(radio: HTMLElement, label: string) {
      if (radio.getAttribute('aria-checked') === 'true') return
      await new Promise<void>((resolve, reject) => {
        const observer = new MutationObserver(confirmSelection)
        const timeout = setTimeout(() => {
          observer.disconnect()
          reject(new Error(`The website did not confirm the selection for ${label}. Review the tab for any values already applied.`))
        }, 2500)
        function confirmSelection() {
          if (radio.getAttribute('aria-checked') !== 'true') return
          clearTimeout(timeout)
          observer.disconnect()
          resolve()
        }
        observer.observe(radio, { attributes: true, attributeFilter: ['aria-checked'] })
        radio.click()
        confirmSelection()
      })
    }

    for (const { control, apply } of [...assignments, ...imageAssignments]) {
      if (!control.isConnected || location.href !== request.url) throw new Error('The page changed while filling. Review the tab for any values already applied.')
      await apply()
    }
    return { fields: snapshot(), signature }
  }
}

const aliases = [
  ['name', 'full name', 'attendee name', 'contact name', 'performer name', 'display name', 'stage name', 'display stage name'], ['title', 'product title', 'product name', 'item name', 'item title'],
  ['description', 'notes', 'item description', 'product description'], ['date', 'event date', 'listing date'],
  ['time', 'start time', 'event time'], ['quantity', 'stock quantity', 'units'], ['location', 'venue', 'based in', 'current city', 'service location', 'service area'],
  ['image', 'photo', 'product image', 'product photo'], ['video', 'clip', 'product video'],
  ['age', 'age in years', 'years old'], ['sex', 'gender', 'identity sex'], ['profession', 'occupation', 'acting role', 'profession niche', 'niche profession'],
  ['languages', 'spoken languages', 'languages spoken'], ['special skills', 'performance skills', 'performer skills', 'performance specialties', 'specialties skills', 'skills list', 'talents'],
  ['bio', 'about you', 'artist biography', 'brief bio', 'personal introduction', 'short personal introduction', 'listing description'],
]

export function normalize(value: string) {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

export function proposedValue(field: PageField, templateField: TemplateField) {
  const value = templateField.value
  if (!field.supported || !value.trim() || templateField.type === 'Image' || templateField.type === 'Video') return undefined
  if (field.kind === 'checkbox') return /^(true|false)$/i.test(value) ? value.toLowerCase() : undefined
  if (field.kind === 'radio' || field.kind === 'select-one') {
    const matches = field.options.filter(option => option.value === value || normalize(option.label) === normalize(value))
    return matches.length === 1 ? matches[0].value : undefined
  }
  if (templateField.type === 'Checkbox') return undefined
  if (field.kind === 'number' && !Number.isFinite(Number(value))) return undefined
  if (field.kind === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined
  if (field.kind === 'time' && !/^\d{2}:\d{2}(:\d{2})?$/.test(value)) return undefined
  return value
}

export function suggest(field: PageField, templateFields: TemplateField[]) {
  const names = [field.label, field.name, field.id].map(normalize).filter(Boolean)
  const compatible = templateFields.filter(item => proposedValue(field, item) !== undefined)
  const exact = compatible.filter(item => names.includes(normalize(item.label)))
  if (exact.length) return exact.length === 1 ? exact[0].id : ''
  const matching = compatible.filter(item => aliases.some(group => group.includes(normalize(item.label)) && names.some(name => group.includes(name))))
  return matching.length === 1 ? matching[0].id : ''
}
