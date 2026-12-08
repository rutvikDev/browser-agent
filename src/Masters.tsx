import { useEffect, useState, type FormEvent } from 'react'
import { ExternalLink, FileText, Globe, ImagePlus, Plus, Trash2 } from 'lucide-react'
import { Editor, Empty, Heading, MediaAsset } from './components'
import { errorMessage, fieldTypes, hostPermission, store, websiteUrl, type Template, type Website } from './data'
import { mediaStore, sizeLabel, type Media } from './media'
import { useSchedules } from './assistant/Scheduler'

type Notify = (message: string, error?: boolean) => void

export function Websites({ records, notify }: { records: Website[]; notify: Notify }) {
  const [draft, setDraft] = useState<Website>()
  const [grants, setGrants] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let current = true
    const refresh = async () => {
      try {
        const entries = await Promise.all(records.map(async site => [site.id, await chrome.permissions.contains(hostPermission(site.url))] as const))
        if (current) setGrants(Object.fromEntries(entries))
      } catch (error) { if (current) notify(errorMessage(error), true) }
    }
    void refresh()
    chrome.permissions.onAdded.addListener(refresh)
    chrome.permissions.onRemoved.addListener(refresh)
    return () => {
      current = false
      chrome.permissions.onAdded.removeListener(refresh)
      chrome.permissions.onRemoved.removeListener(refresh)
    }
  }, [records, notify])

  async function act(operation: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    try { await operation() } catch (error) { notify(errorMessage(error), true) }
    finally { setBusy(false) }
  }

  function save(event: FormEvent) {
    event.preventDefault()
    if (!draft) return
    void act(async () => {
      const name = draft.name.trim()
      if (!name) throw new Error('Enter a website name.')
      const url = websiteUrl(draft.url).href
      const previous = records.find(site => site.id === draft.id)
      if (previous) {
        const oldScope = hostPermission(previous.url)
        const shared = records.some(other => other.id !== draft.id && hostPermission(other.url).origins[0] === oldScope.origins[0])
        if (hostPermission(url).origins[0] !== oldScope.origins[0] && !shared) await chrome.permissions.remove(oldScope)
      }
      await store.save('website', { ...draft, name, url })
      setDraft(undefined)
      notify('Website saved.')
    })
  }

  return <>
    <Heading title="Website Master" description="Manage the pages available to your workflows." action={<button className="button primary" onClick={() => setDraft({ id: crypto.randomUUID(), name: '', url: '', enabled: true })}><Plus size={18} /> Add website</button>} />
    {draft && <Editor title={records.some(site => site.id === draft.id) ? 'Edit website' : 'Add website'} onClose={() => setDraft(undefined)}>
      <form className="editor-body grid gap-4" onSubmit={save}>
        <label>Website name<input autoFocus required value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
        <label>Authorized page URL<input required type="url" placeholder="https://example.com/form" value={draft.url} onChange={event => setDraft({ ...draft, url: event.target.value })} /></label>
        <label className="check"><input required type="checkbox" defaultChecked={records.some(site => site.id === draft.id && site.url === draft.url)} key={`${draft.id}:${records.some(site => site.id === draft.id && site.url === draft.url)}`} />I am authorized to use this page for form assistance.</label>
        <button className="button primary justify-self-start" disabled={busy}>Save website</button>
      </form>
    </Editor>}
    <section className="panel">
      {records.length === 0 && <Empty>No websites configured.</Empty>}
      {records.map(site => <article key={site.id} className="record">
        <span className="tile-icon"><Globe size={20} /></span>
        <div className="record-info"><h3>{site.name}</h3><p>{site.url}</p><div className="flex flex-wrap gap-2 mt-2"><span className={`badge ${site.enabled ? 'completed' : ''}`}><i />{site.enabled ? 'Enabled' : 'Disabled'}</span><span className="badge">{grants[site.id] ? 'Host access granted' : 'Host access needed'}</span></div></div>
        <div className="row-actions">
          <button className="button secondary small" disabled={!site.enabled || busy} onClick={() => void act(() => chrome.tabs.create({ url: site.url }))}><ExternalLink size={15} /> Open</button>
          <button className="button secondary small" disabled={busy} onClick={() => void act(async () => {
            const scope = hostPermission(site.url)
            if (grants[site.id]) {
              await chrome.permissions.remove(scope)
              notify('Host access revoked.')
            } else {
              const granted = await chrome.permissions.request(scope)
              notify(granted ? 'Host access granted.' : 'Host access was declined.', !granted)
            }
          })}>{grants[site.id] ? 'Revoke access' : 'Grant access'}</button>
          <button className="button secondary small" disabled={busy} onClick={() => void act(() => store.save('website', { ...site, enabled: !site.enabled }))}>{site.enabled ? 'Disable' : 'Enable'}</button>
          <button className="button secondary small" onClick={() => setDraft(site)}>Edit</button>
          <button className="icon-button danger" aria-label={`Delete ${site.name}`} disabled={busy} onClick={() => {
            if (window.confirm(`Delete ${site.name}?`)) void act(async () => {
              const scope = hostPermission(site.url)
              if (!records.some(other => other.id !== site.id && hostPermission(other.url).origins[0] === scope.origins[0])) await chrome.permissions.remove(scope)
              await store.remove('website', site.id)
              if (draft?.id === site.id) setDraft(undefined)
            })
          }}><Trash2 size={17} /></button>
        </div>
      </article>)}
    </section>
  </>
}

export function Templates({ records, media, notify }: { records: Template[]; media: Media[]; notify: Notify }) {
  const schedules = useSchedules()
  const [draft, setDraft] = useState<Template>()
  const [busy, setBusy] = useState(false)
  async function save(event: FormEvent) {
    event.preventDefault()
    if (!draft || busy) return
    setBusy(true)
    try {
      const name = draft.name.trim()
      const fields = draft.fields.map(field => ({ ...field, label: field.label.trim() }))
      if (!name || fields.some(field => !field.label)) throw new Error('Enter a name for the template and each field.')
      await store.save('template', { ...draft, name, fields })
      setDraft(undefined)
      notify('Template saved.')
    } catch (error) { notify(errorMessage(error), true) }
    finally { setBusy(false) }
  }
  return <>
    <Heading title="Data Template Master" description="Save reusable values and attach references from your media library." action={<button className="button primary" onClick={() => setDraft({ id: crypto.randomUUID(), name: '', fields: [] })}><Plus size={18} /> New template</button>} />
    {draft && <Editor title={records.some(item => item.id === draft.id) ? 'Edit template' : 'New template'} onClose={() => setDraft(undefined)}>
      <form className="editor-body grid gap-4" onSubmit={save}>
        <label>Template name<input autoFocus required value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
        {draft.fields.map((field, index) => {
          const update = (changes: Partial<typeof field>) => setDraft({ ...draft, fields: draft.fields.map(item => item.id === field.id ? { ...item, ...changes } : item) })
          const isMedia = field.type === 'Image' || field.type === 'Video'
          const options = media.filter(item => item.file.type.startsWith(`${field.type.toLowerCase()}/`))
          return <div className="field-editor" key={field.id}>
            <label>Field name<input aria-label={`Field ${index + 1} name`} required value={field.label} onChange={event => update({ label: event.target.value })} placeholder="e.g. Description" /></label>
            <label>Type<select aria-label={`Field ${index + 1} type`} value={field.type} onChange={event => update({ type: event.target.value as typeof field.type, value: '' })}>{fieldTypes.map(type => <option key={type}>{type}</option>)}</select></label>
            <label>Saved value{isMedia ? <select value={field.value} onChange={event => update({ value: event.target.value })}>
              <option value="">Select a library file</option>{field.value && !options.some(item => item.id === field.value) && <option value={field.value}>Removed file</option>}{options.map(item => <option value={item.id} key={item.id}>{item.file.name}</option>)}
            </select> : field.type === 'Checkbox' ? <select value={field.value} onChange={event => update({ value: event.target.value })}><option value="">Choose</option><option value="true">Checked</option><option value="false">Unchecked</option></select> : field.type === 'Text' ? <textarea rows={1} value={field.value} onChange={event => update({ value: event.target.value })} /> : <input type={field.type.toLowerCase()} step={field.type === 'Number' ? 'any' : undefined} value={field.value} onChange={event => update({ value: event.target.value })} />}</label>
            <button className="icon-button danger" type="button" aria-label={`Remove field ${index + 1}`} onClick={() => setDraft({ ...draft, fields: draft.fields.filter(item => item.id !== field.id) })}><Trash2 size={17} /></button>
          </div>
        })}
        <div className="flex flex-wrap gap-2"><button type="button" className="button secondary" onClick={() => setDraft({ ...draft, fields: [...draft.fields, { id: crypto.randomUUID(), label: '', type: 'Text', value: '' }] })}><Plus size={17} /> Add field</button><button className="button primary" disabled={busy}>Save template</button></div>
      </form>
    </Editor>}
    <section className="panel">
      {!records.length && <Empty>No saved templates.</Empty>}
      {records.map(template => <article key={template.id} className="record">
        <span className="tile-icon mint"><FileText size={20} /></span><div className="record-info"><h3>{template.name}</h3><p>{template.fields.length} {template.fields.length === 1 ? 'field' : 'fields'} · {template.fields.filter(field => ['Image', 'Video'].includes(field.type) && field.value).length} media references</p>
          <p>{schedules.filter(item => item.status === 'pending' && item.jobs.some(job => job.profile.id === template.id)).length} pending schedules</p></div>
        <button className="button secondary small" onClick={() => setDraft(template)}>Edit</button>
        <button className="icon-button danger" aria-label={`Delete ${template.name}`} onClick={async () => {
          if (!window.confirm(`Delete ${template.name}?`)) return
          try {
            await store.remove('template', template.id)
            if (draft?.id === template.id) setDraft(undefined)
          } catch (error) { notify(errorMessage(error), true) }
        }}><Trash2 size={17} /></button>
      </article>)}
    </section>
  </>
}

export function Library({ media, refresh, notify }: { media: Media[]; refresh: () => Promise<void>; notify: Notify }) {
  const [busy, setBusy] = useState(false)
  return <>
    <Heading title="Media Library" description="Keep images and videos ready for manual attachment." action={<label className="button primary upload"><ImagePlus size={18} /> Add media<input type="file" multiple disabled={busy} accept="image/*,video/*" onChange={async event => {
      const files = [...(event.target.files ?? [])]
      event.target.value = ''
      setBusy(true)
      try {
        const results = await Promise.allSettled(files.map(file => Promise.resolve().then(() => mediaStore.add(file))))
        await refresh()
        const errors = results.flatMap(result => result.status === 'rejected' ? [errorMessage(result.reason)] : [])
        notify(errors.length ? errors.join(' ') : `${files.length} ${files.length === 1 ? 'file' : 'files'} added.`, Boolean(errors.length))
      } catch (error) { notify(errorMessage(error), true) }
      finally { setBusy(false) }
    }} /></label>} />
    {!media.length && <section className="panel"><Empty>Select a local image or video to get started. Maximum 100 MB per file.</Empty></section>}
    <div className="media-grid">{media.map(item => <article className="panel media-card" key={item.id}>
      <h3>{item.file.name}</h3><p>{item.file.type} · {sizeLabel(item.file.size)}</p>
      <MediaAsset item={item} preview />
      <button className="icon-button danger" aria-label={`Remove ${item.file.name}`} disabled={busy} onClick={async () => {
        if (!window.confirm(`Remove ${item.file.name} from the library?`)) return
        try { await mediaStore.remove(item.id); await refresh() }
        catch (error) { notify(errorMessage(error), true) }
      }}><Trash2 size={17} /></button>
    </article>)}</div>
  </>
}
