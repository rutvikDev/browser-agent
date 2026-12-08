import { useEffect, useState, type FormEvent } from 'react'
import { ExternalLink, Globe, Plus, Trash2 } from 'lucide-react'
import { Editor, Empty, Heading } from './components'
import { errorMessage, hostPermission, store, websiteUrl, type Website } from './data'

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
