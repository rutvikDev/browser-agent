import { useState } from 'react'
import { ArrowRight, Check, ExternalLink, ScanLine } from 'lucide-react'
import { Empty, Heading, MediaAsset, StatusBadge } from './components'
import { errorMessage, hostPermission, store, type Activity, type Template, type Website } from './data'
import { inspectForm, proposedValue, suggest, type PageField, type Write } from './form'
import type { Media } from './media'
import { waitForApprovedPage } from './navigation'
import { compatibleImages, planImageWrites, suggestImages, templateImages, withStagedImages, type ImageWrite, type TemplateImage } from './attachments'
import { publishExecutionStatus, type ExecutionPhase } from './assistant/executionStatus'
import { closeManagedTabs, registerManagedTab, unregisterManagedTab } from './assistant/managedTabs'
import { sanitizePostingTitle } from './assistant/postingTitle'

export type Run = {
  activity: Activity; site: Website; template: Template; tabId?: number; documentId?: string
  pageUrl?: string; fields?: PageField[]; signature?: string
}

async function inspect(run: Run, writes?: Write[], images?: ImageWrite[], assets: Media[] = []) {
  if (run.tabId === undefined || !run.pageUrl) throw new Error('The workflow tab is unavailable.')
  const savedSite = (await store.read()).websites.find(site => site.id === run.site.id)
  if (!savedSite?.enabled || savedSite.url !== run.site.url) throw new Error('The website configuration changed. Start a new workflow.')
  if (writes) {
    if (!run.documentId) throw new Error('The reviewed document is unavailable. Start a new workflow.')
    const tab = await chrome.tabs.get(run.tabId)
    if (tab.url !== run.pageUrl || tab.pendingUrl || tab.status !== 'complete') {
      throw new Error('The form tab has changed since review. Start a new workflow before filling it.')
    }
  }

  const url = run.pageUrl
  const target = run.documentId ? { tabId: run.tabId, documentIds: [run.documentId] } : { tabId: run.tabId }
  return withStagedImages(target, url, assets, async transferId => {
    const [result] = await chrome.scripting.executeScript({
      target, func: inspectForm, args: [{ url, signature: run.signature, writes, images, transferId }],
    })
    if (!result?.result) throw new Error('The page could not be inspected or the reviewed form changed. Check the tab and start a new workflow.')
    if ('error' in result.result) throw new Error(result.result.error)
    return { ...result.result, documentId: result.documentId }
  })
}

function pageIssues(fields: PageField[], writes: Map<number, string>, images: ImageWrite[] = []) {
  const issues = fields.flatMap(field => {
    if (images.some(image => image.key === field.key)) return []
    if (writes.has(field.key)) {
      if (field.kind === 'checkbox' && field.required && writes.get(field.key) === 'false') return [`Required checkbox “${field.label}” is unchecked.`]
      return []
    }
    if (field.required && !field.filled) {
      if (field.kind === 'checkbox') return [`Required checkbox “${field.label}” is unchecked.`]
      return [`${field.label} is required${field.kind === 'file' ? ' and needs an attachment' : field.supported ? '' : ' and needs manual entry'}.`]
    }
    if (!field.valid) return [`${field.label} needs a valid value.`]
    return []
  })
  return [...new Set(issues)]
}

function ImagePicker({ field, images, selected, disabled, onChange }: {
  field: PageField; images: TemplateImage[]; selected: string[]; disabled: boolean; onChange: (ids: string[]) => void
}) {
  const candidates = compatibleImages(field, images)
  if (!field.upload || !candidates.length) return 'Choose on website'
  if (field.upload.multiple) return <fieldset aria-label={`Images for ${field.label}`} disabled={disabled} className="grid gap-2">
    {candidates.map(({ field: item, asset }) => <label className="check" key={item.id}>
      <input type="checkbox" checked={selected.includes(item.id)} onChange={event => {
        onChange(event.target.checked ? [...selected, item.id] : selected.filter(id => id !== item.id))
      }} />
      {asset.file.name}
    </label>)}
  </fieldset>
  return <select aria-label={`Image for ${field.label}`} disabled={disabled} value={selected[0] ?? ''} onChange={event => onChange(event.target.value ? [event.target.value] : [])}>
    <option value="">Leave as is</option>
    {candidates.map(({ field: item, asset }) => <option key={item.id} value={item.id}>{asset.file.name}</option>)}
  </select>
}

export function Workflow({ websites, templates, media, selected, setSelected, run, setRun, notify }: {
  websites: Website[]; templates: Template[]; media: Media[]; selected: string; setSelected: (id: string) => void
  run?: Run; setRun: (run?: Run) => void; notify: (message: string, error?: boolean) => void
}) {
  const [templateId, setTemplateId] = useState('')
  const [mapping, setMapping] = useState<Record<number, string>>({})
  const [imageMapping, setImageMapping] = useState<Record<number, string[]>>({})
  const [busy, setBusy] = useState(false)
  const active = run && ['Pending', 'Running', 'Review Required'].includes(run.activity.status)
  const site = websites.find(item => item.id === selected && item.enabled)
  const template = templates.find(item => item.id === templateId)
  const fields = run?.fields ?? []
  const images = templateImages(run?.template.fields ?? [], media)
  const imageWrites = planImageWrites(fields, images, imageMapping)
  const imageCount = imageWrites.reduce((count, write) => count + write.files.length, 0)
  const writes = new Map(fields.flatMap(field => {
    const item = run?.template.fields.find(entry => entry.id === mapping[field.key])
    const raw = item && proposedValue(field, item)
    if (raw === undefined) return []
    const isTitleField = item?.label.trim().toLowerCase() === 'post title' || (field.kind === 'text' && /title|headline|subject/i.test(field.label))
    if (!isTitleField) return [[field.key, raw] as const]
    const value = sanitizePostingTitle(raw)
    return value ? [[field.key, value] as const] : []
  }))
  const issues = run?.activity.applied ? run.activity.issues : pageIssues(fields, writes, imageWrites)

  async function update(current: Run, changes: Partial<Activity>) {
    const revised = { ...current, activity: { ...current.activity, ...changes } }
    await store.save('activity', revised.activity)
    setRun(revised)
    return revised
  }

  async function start() {
    if (!site || !template || busy || active) return
    setBusy(true)
    setMapping({})
    setImageMapping({})
    let current: Run = { site, template, activity: { id: crypto.randomUUID(), website: site.name, template: template.name, started: new Date().toISOString(), status: 'Pending', issues: [] } }
    const emit = (message: string, phase: ExecutionPhase = 'running') => {
      void publishExecutionStatus({ operationId: current.activity.id, workflow: `Form Automation · ${template.name}`, message, phase })
    }
    try {
      emit('Preparing form data...')
      // Permission prompts must originate directly from a user gesture.
      const [granted] = await Promise.all([chrome.permissions.request(hostPermission(site.url)), update(current, {})])
      if (!granted) {
        emit('Operation cancelled.', 'cancelled')
        await update(current, { status: 'Cancelled', error: 'Host access was declined.' })
        return
      }
      current = await update(current, { status: 'Running' })
      emit('Navigating to the target website...')
      const tab = await chrome.tabs.create({ url: site.url, active: false })
      if (tab.id === undefined) throw new Error('Chrome did not create a workflow tab.')
      registerManagedTab(current.activity.id, tab.id, { origin: new URL(site.url).origin, preserveIfActive: true })
      current = { ...current, tabId: tab.id }
      current = { ...current, pageUrl: await waitForApprovedPage(tab.id, site.url) }
      emit('Analyzing the current webpage...')
      current = { ...current, ...await inspect(current) }
      emit('Identifying form fields...')
      const proposed = Object.fromEntries(current.fields!.map(field => [field.key, field.filled ? '' : suggest(field, template.fields)]))
      const availableImages = templateImages(template.fields, media)
      const selections = Object.fromEntries(current.fields!.map(field => [field.key, suggestImages(field, availableImages)]))
      const plannedImages = planImageWrites(current.fields!, availableImages, selections)
      const values = new Map(current.fields!.flatMap(field => {
        const entry = template.fields.find(item => item.id === proposed[field.key])
        const value = entry && proposedValue(field, entry)
        return value === undefined ? [] : [[field.key, value] as const]
      }))
      setMapping(proposed)
      setImageMapping(selections)
      await update(current, { status: 'Review Required', issues: current.fields!.length ? pageIssues(current.fields!, values, plannedImages) : ['No visible form fields found.'] })
      emit('Operation completed.', 'completed')
    } catch (error) {
      await closeManagedTabs(current.activity.id, { preserveIfActive: true })
      emit('Form submission failed.', 'failed')
      try { await update(current, { status: 'Failed', error: errorMessage(error) }) }
      catch (saveError) { notify(errorMessage(saveError), true) }
    } finally { setBusy(false) }
  }

  async function apply() {
    if (!run || busy || run.activity.applied) return
    setBusy(true)
    const emit = (message: string, phase: ExecutionPhase = 'running') => {
      void publishExecutionStatus({ operationId: run.activity.id, workflow: `Form Automation · ${run.template.name}`, message, phase })
    }
    try {
      emit(imageCount ? 'Uploading photos...' : 'Filling form fields...')
      const assetIds = new Set(imageWrites.flatMap(image => image.files))
      const result = await inspect(run, fields.flatMap(field => {
        const value = writes.get(field.key)
        return value === undefined ? [] : [{ key: field.key, value, wasFilled: field.filled }]
      }), imageWrites, media.filter(item => assetIds.has(item.id)))
      emit('Verifying completed fields...')
      await update({ ...run, ...result }, { applied: true, attachedImages: imageCount, error: undefined, issues: pageIssues(result.fields, new Map()) })
      emit('Operation completed.', 'completed')
      notify(imageCount ? `${imageCount} ${imageCount === 1 ? 'image attached' : 'images attached'}. Review and submit on the website.` : 'Review the website tab and submit there.')
    } catch (error) {
      await closeManagedTabs(run.activity.id, { preserveIfActive: true })
      emit('Form submission failed.', 'failed')
      const message = errorMessage(error)
      try { await update(run, { error: message, issues }) }
      catch (saveError) { notify(errorMessage(saveError), true) }
    } finally { setBusy(false) }
  }

  async function finish(status: 'Cancelled' | 'Completed') {
    if (!run || busy) return
    setBusy(true)
    try {
      await update(run, { status, issues: run.activity.applied ? run.activity.issues : issues })
      if (status === 'Cancelled') {
        await closeManagedTabs(run.activity.id, { preserveIfActive: true })
      } else if (run.tabId !== undefined) {
        unregisterManagedTab(run.activity.id, run.tabId)
      }
      void publishExecutionStatus({
        operationId: run.activity.id,
        workflow: `Form Automation · ${run.template.name}`,
        message: status === 'Cancelled' ? 'Operation cancelled.' : 'Form submission completed.',
        phase: status === 'Cancelled' ? 'cancelled' : 'completed',
      })
    }
    catch (error) { notify(errorMessage(error), true) }
    finally { setBusy(false) }
  }

  const mediaFields = run?.template.fields.filter(field => field.type === 'Image' || field.type === 'Video') ?? []
  return <>
    <Heading title="Workflow Configuration" description="Choose a website and a template, then review the fields before applying values." />
    <section className="panel"><div className="panel-head"><h2>Start a workflow</h2></div>
      <div className="editor-body workflow-select">
        <label>Website<select aria-label="Website" disabled={busy || Boolean(active)} value={site?.id ?? ''} onChange={event => setSelected(event.target.value)}><option value="">Select an enabled website</option>{websites.filter(item => item.enabled).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Data template<select aria-label="Data template" disabled={busy || Boolean(active)} value={template?.id ?? ''} onChange={event => setTemplateId(event.target.value)}><option value="">Select a saved template</option>{templates.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>
        <button className="button primary" disabled={!site || !template || busy || Boolean(active)} onClick={() => void start()}><ScanLine size={18} /> Open & scan</button>
      </div>
    </section>
    {run && <section className="panel review">
      <div className="panel-head"><div><h2>{run.site.name}</h2><p>{run.template.name}</p></div><StatusBadge status={run.activity.status} /></div>
      <div className="editor-body grid gap-4">
        {run.activity.error && <p className="notice error" role="alert">{run.activity.error}</p>}
        {run.activity.status === 'Pending' && <p role="status">Waiting for Chrome to confirm host access…</p>}
        {run.activity.status === 'Running' && <p role="status">Waiting for the website to load…</p>}
        {run.activity.status === 'Review Required' && <>
          {issues.length > 0 && <div className="notice"><strong>Needs attention</strong><ul>{issues.map(issue => <li key={issue}>{issue}</li>)}</ul></div>}
          {run.activity.applied ? <p>{run.activity.attachedImages ? `${run.activity.attachedImages} ${run.activity.attachedImages === 1 ? 'image attached' : 'images attached'}. ` : ''}Review the website tab and submit there. Return here to record completion.</p> :
            fields.length ? <div className="table-wrap"><table><thead><tr><th>Website field</th><th>Template value</th><th>Field status</th></tr></thead><tbody>
              {fields.map(field => {
                const planned = imageWrites.some(image => image.key === field.key)
                return <tr key={field.key}>
                <td><strong>{field.label}</strong>{field.required && <span className="required"> Required</span>}<small>{field.kind}</small></td>
                <td>{field.supported ? <select aria-label={`Value for ${field.label}`} disabled={busy} value={mapping[field.key] ?? ''} onChange={event => setMapping({ ...mapping, [field.key]: event.target.value })}>
                  <option value="">Leave as is</option>{run.template.fields.filter(item => proposedValue(field, item) !== undefined).map(item => <option key={item.id} value={item.id}>{item.value}</option>)}
                </select> : field.kind === 'file' ? <ImagePicker field={field} images={images} selected={imageMapping[field.key] ?? []} disabled={busy} onChange={ids => setImageMapping({ ...imageMapping, [field.key]: ids })} /> : 'Manual entry'}</td>
                <td>{planned ? 'Ready to attach' : writes.has(field.key) ? field.filled ? 'Replace existing value' : 'Ready to fill' : field.filled ? field.valid ? 'Already provided' : 'Needs correction' : field.required ? 'Missing' : 'Optional'}</td>
              </tr>})}
            </tbody></table></div> : <Empty>No visible fields detected. You can open the page to finish manually.</Empty>}
          {mediaFields.length > 0 && <div className="attachments"><h3>Template attachments</h3><p>Matched images attach when you apply the workflow. Download a copy for fields handled on the website.</p>{mediaFields.map(field => {
            const item = media.find(asset => asset.id === field.value)
            return <div className="attachment" key={field.id}><strong>{field.label}</strong>{item ? <MediaAsset item={item} /> : <span>{field.value ? 'File was removed' : 'No file selected'}</span>}</div>
          })}</div>}
        </>}
        <div className="flex flex-wrap gap-2">
          {run.activity.status === 'Review Required' && !run.activity.applied && <button className="button primary" disabled={busy} onClick={() => void apply()}>{imageCount ? `Apply and attach ${imageCount} ${imageCount === 1 ? 'image' : 'images'}` : writes.size ? `Apply ${writes.size} ${writes.size === 1 ? 'value' : 'values'}` : 'Continue with manual entry'} <ArrowRight size={17} /></button>}
          {run.tabId !== undefined && <button className="button secondary" onClick={async () => {
            try {
              const tab = await chrome.tabs.update(run.tabId!, { active: true })
              if (tab) await chrome.windows.update(tab.windowId, { focused: true })
            } catch (error) { notify(errorMessage(error), true) }
          }}><ExternalLink size={16} /> View website tab</button>}
          {active && <button className="button secondary" disabled={busy} onClick={() => void finish('Cancelled')}>Cancel workflow</button>}
          {active && run.activity.applied && <button className="button primary" disabled={busy} onClick={() => void finish('Completed')}><Check size={17} /> Mark submitted</button>}
        </div>
      </div>
    </section>}
  </>
}
