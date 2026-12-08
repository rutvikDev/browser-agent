import { useState, type FormEvent } from 'react'
import { errorMessage, store, websiteUrl, type TemplateField } from '../data'
import { mediaStore } from '../media'

export type EntryKind = 'profile' | 'website'
const profileFields = [
  ['Age', 'Number'], ['Sex', 'Text'], ['Profession', 'Text'], ['Location', 'Text'],
  ['Languages', 'Text'], ['Special Skills', 'Text'], ['Bio', 'Text'],
] as const
const photos = ['Headshot', 'Portrait', 'Full-Length Photo']

export function CreateEntry({ kind, close, saved }: { kind: EntryKind; close: () => void; saved: (message: string) => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    const value = (key: string) => String(form.get(key) ?? '').trim()
    const name = value('name')
    const id = crypto.randomUUID()
    const files: string[] = []
    setBusy(true)
    setError('')
    try {
      if (!name) throw new Error('Enter a name.')
      if (kind === 'website') {
        await store.save('website', { id, name, url: websiteUrl(value('url')).href, enabled: true })
      } else {
        const fields: TemplateField[] = [{ id: crypto.randomUUID(), label: 'Name', type: 'Text', value: name }]
        for (const [label, type] of profileFields) {
          if (value(label)) fields.push({ id: crypto.randomUUID(), label, type, value: value(label) })
        }
        for (const label of photos) {
          const file = form.get(label)
          if (!(file instanceof File) || !file.name) continue
          if (!file.type.startsWith('image/')) throw new Error('Choose an image for ' + label + '.')
          const asset = await mediaStore.add(file)
          files.push(String(asset))
          fields.push({ id: crypto.randomUUID(), label, type: 'Image', value: String(asset) })
        }
        await store.save('template', { id, name, fields })
      }
      saved(name + ' saved.')
    } catch (e) {
      await Promise.allSettled(files.map(file => mediaStore.remove(file)))
      setError(errorMessage(e))
    } finally { setBusy(false) }
  }
  return <form className="chat-plan chat-create" onSubmit={save}>
    <h3>Add {kind === 'profile' ? 'a profile' : 'a website'}</h3>
    <p>Save it here without using AI credits.</p>
    <label>{kind === 'profile' ? 'Full name' : 'Website name'}<input name="name" required autoFocus /></label>
    {kind === 'website' ? <label>Website URL<input name="url" type="url" required placeholder="https://example.com/form" /></label> : <>
      {profileFields.map(([label, type]) => <label key={label}>{label}{label === 'Bio' ? <textarea name={label} rows={2} /> : <input name={label} type={type === 'Number' ? 'number' : 'text'} />}</label>)}
      {photos.map(label => <label key={label}>{label}<input name={label} type="file" accept="image/*" /></label>)}
    </>}
    {error && <p role="alert" className="notice error">{error}</p>}
    <div className="chat-tools"><button className="button primary small" disabled={busy}>Save {kind}</button><button type="button" className="button secondary small" disabled={busy} onClick={close}>Cancel</button></div>
  </form>
}
