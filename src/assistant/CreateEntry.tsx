import { useState, type FormEvent } from 'react'
import { errorMessage, store, websiteUrl } from '../data'
import { profileDetails, profileField, profilePhotos, saveProfile } from '../profileData'

export type EntryKind = 'profile' | 'website'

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
    setBusy(true)
    setError('')
    try {
      if (!name) throw new Error('Enter a name.')
      if (kind === 'website') {
        await store.save('website', { id, name, url: websiteUrl(value('url')).href, enabled: true })
      } else {
        const fields = [profileField('Name', 'Text', name)]
        const uploads = new Map<string, File>()
        for (const [label, type] of profileDetails) {
          if (value(label)) fields.push(profileField(label, type, value(label)))
        }
        for (const label of profilePhotos) {
          const file = form.get(label)
          if (!(file instanceof File) || !file.name) continue
          const field = profileField(label, 'Image')
          fields.push(field)
          uploads.set(field.id, file)
        }
        await saveProfile({ id, name, fields }, uploads)
      }
      saved(name + ' saved.')
    } catch (e) {
      setError(errorMessage(e))
    } finally { setBusy(false) }
  }
  return <form className="chat-plan chat-create" onSubmit={save}>
    <h3>Add {kind === 'profile' ? 'a profile' : 'a website'}</h3>
    <p>Save it here without using AI credits.</p>
    <label>{kind === 'profile' ? 'Full name' : 'Website name'}<input name="name" required autoFocus /></label>
    {kind === 'website' ? <label>Website URL<input name="url" type="url" required placeholder="https://example.com/form" /></label> : <>
      {profileDetails.map(([label, type]) => <label key={label}>{label}{label === 'Bio' ? <textarea name={label} rows={2} /> : <input name={label} type={type === 'Number' ? 'number' : 'text'} />}</label>)}
      {profilePhotos.map(label => <label key={label}>{label}<input name={label} type="file" accept="image/*" /></label>)}
    </>}
    {error && <p role="alert" className="notice error">{error}</p>}
    <div className="chat-tools"><button className="button primary small" disabled={busy}>Save {kind}</button><button type="button" className="button secondary small" disabled={busy} onClick={close}>Cancel</button></div>
  </form>
}
