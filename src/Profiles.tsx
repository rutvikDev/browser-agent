import { useState, type FormEvent } from 'react'
import { ImagePlus, Plus, Trash2 } from 'lucide-react'
import { Empty, Heading, MediaAsset, MediaPreview, MediaThumbnail, ProfileDialog } from './components'
import { errorMessage, fieldTypes, store, type Template, type TemplateField } from './data'
import { imageFormats, mediaStore, validateMediaFile, type Media } from './media'
import { profileDetails, profileField, profilePhotos, saveProfile, templateProfileChoices, templateProfileHints, templateProfileSections } from './profileData'
import { useSchedules } from './assistant/Scheduler'

type Notify = (message: string, error?: boolean) => void
type Modal = { kind: 'profile'; profile?: Template } | { kind: 'unassigned' }
const acceptImages = imageFormats.join(',')

function isMedia(field: TemplateField) {
  return field.type === 'Image' || field.type === 'Video'
}

function linkedName(profile: Template) {
  return profile.fields.find(field => field.type === 'Text' && field.label.toLowerCase() === 'name' && field.value === profile.name)
}

function sectionFields(fields: TemplateField[], definitions: readonly (readonly [string, TemplateField['type']])[]) {
  return definitions.flatMap(([label, type]) => {
    const field = fields.find(item => item.label.toLowerCase() === label.toLowerCase() && item.type === type)
    return field ? [field] : []
  })
}

function prepareProfile(profile?: Template): Template {
  const draft = profile ?? { id: crypto.randomUUID(), name: '', fields: [profileField('Name', 'Text')] }
  const fields = [...draft.fields]
  if (linkedName(draft)) {
    for (const [label, type] of profileDetails) {
      if (!fields.some(field => field.label.toLowerCase() === label.toLowerCase())) fields.push(profileField(label, type))
    }
  }
  for (const section of templateProfileSections) {
    for (const [label, type] of section.fields) {
      if (!fields.some(field => field.label.toLowerCase() === label.toLowerCase())) fields.push(profileField(label, type))
    }
  }
  const images = fields.filter(field => field.type === 'Image')
  const slots = profilePhotos.filter(label => !images.some(field => field.label === label))
  for (const label of slots.slice(0, Math.max(0, profilePhotos.length - images.length))) {
    fields.push(profileField(label, 'Image'))
  }
  return { ...draft, fields }
}

function FieldValue({ field, label, media, setValue, choices }: {
  field: TemplateField; label: string; media: Media[]; setValue: (value: string) => void; choices?: readonly string[]
}) {
  if (isMedia(field)) {
    const options = media.filter(item => item.file.type.startsWith(field.type.toLowerCase() + '/'))
    return <select aria-label={label} value={field.value} onChange={event => setValue(event.target.value)}>
      <option value="">Select a saved file</option>
      {field.value && !options.some(item => item.id === field.value) && <option value={field.value}>Removed file</option>}
      {options.map(item => <option value={item.id} key={item.id}>{item.file.name}</option>)}
    </select>
  }
  if (field.type === 'Checkbox') return <select aria-label={label} value={field.value} onChange={event => setValue(event.target.value)}>
    <option value="">Choose</option><option value="true">Checked</option><option value="false">Unchecked</option>
  </select>
  if (choices) return <select aria-label={label} value={field.value} onChange={event => setValue(event.target.value)}>
    <option value="">Choose</option>
    {field.value && !choices.includes(field.value) && <option value={field.value}>{field.value}</option>}
    {choices.map(choice => <option key={choice}>{choice}</option>)}
  </select>
  if (field.type === 'Text') {
    const rows = field.label === 'Post body' ? 5 : ['Bio', 'Posting locations', 'Intimate activities'].includes(field.label) ? 3 : 1
    return <textarea aria-label={label} rows={rows} value={field.value} onChange={event => setValue(event.target.value)} />
  }
  return <input aria-label={label} type={field.type.toLowerCase()} step={field.type === 'Number' ? 'any' : undefined} value={field.value} onChange={event => setValue(event.target.value)} />
}

function ProfileEditor({ initial, media, close, refresh, notify }: {
  initial?: Template; media: Media[]; close: () => void; refresh: () => Promise<void>; notify: Notify
}) {
  const [draft, setDraft] = useState(() => prepareProfile(initial))
  const [nameFieldId] = useState(() => linkedName(initial ?? draft)?.id)
  const [standardIds] = useState(() => new Set([
    ...sectionFields(draft.fields, profileDetails),
    ...templateProfileSections.flatMap(section => sectionFields(draft.fields, section.fields)),
  ].map(field => field.id)))
  const [uploads, setUploads] = useState(new Map<string, File>())
  const [photoError, setPhotoError] = useState<{ fieldId: string; message: string }>()
  const [draggingPhoto, setDraggingPhoto] = useState<string>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const schedules = useSchedules()
  const images = draft.fields.filter(field => field.type === 'Image')
  const details = draft.fields.filter(field => field.id !== nameFieldId && field.type !== 'Image')
  const byId = new Map(media.map(item => [item.id, item]))
  const photoCount = images.filter(field => uploads.has(field.id) || byId.has(field.value)).length
  const pending = schedules.filter(schedule => schedule.status === 'pending' && schedule.jobs.some(job => job.profile.id === draft.id)).length

  function update(field: TemplateField, changes: Partial<TemplateField>) {
    setDraft(previous => ({ ...previous, fields: previous.fields.map(item => item.id === field.id ? { ...item, ...changes } : item) }))
  }

  function clearUpload(id: string) {
    setPhotoError(previous => previous?.fieldId === id ? undefined : previous)
    setUploads(previous => {
      const next = new Map(previous)
      next.delete(id)
      return next
    })
  }

  function selectPhoto(fieldId: string, files: FileList | null) {
    if (busy || !files?.length) return
    try {
      if (files.length > 1) throw new Error('Add one image per box.')
      const file = files[0]
      if (!file.type.startsWith('image/')) throw new Error('Choose an image file.')
      validateMediaFile(file)
      setPhotoError(previous => previous?.fieldId === fieldId ? undefined : previous)
      setUploads(previous => new Map(previous).set(fieldId, file))
    } catch (error) {
      setPhotoError({ fieldId, message: errorMessage(error) })
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const name = draft.name.trim()
    const existing = new Set(initial?.fields.map(field => field.id))
    const fields = draft.fields.map(field => ({
      ...field, label: field.label.trim(), value: field.id === nameFieldId ? name : field.value,
    })).filter(field => field.value || uploads.has(field.id) || existing.has(field.id) ||
      (field.type !== 'Image' && !standardIds.has(field.id)))
    if (!name || fields.some(field => !field.label)) { setError('Enter a profile name and a label for each detail.'); return }
    setBusy(true)
    setError('')
    try { await saveProfile({ ...draft, name, fields }, uploads) }
    catch (error) { setError(errorMessage(error)); return }
    finally { setBusy(false) }
    close()
    try { await refresh(); notify(name + ' saved.') }
    catch (error) { notify(errorMessage(error), true) }
  }

  async function removeProfile() {
    if (!initial || !window.confirm(`Delete ${initial.name}?`)) return
    setBusy(true)
    try { await store.remove('template', initial.id); close(); notify('Profile deleted.') }
    catch (error) { setError(errorMessage(error)) }
    finally { setBusy(false) }
  }

  const standard = sectionFields(details, profileDetails)
  const custom = details.filter(field => !standardIds.has(field.id))
  return <ProfileDialog title={initial ? initial.name : 'Add new profile'} busy={busy} close={close}>
    <form onSubmit={save} className="profile-form">
      <fieldset disabled={busy} className="profile-dialog-content">
        <label>Full name<input autoFocus required value={draft.name} onChange={event => setDraft(previous => ({ ...previous, name: event.target.value }))} /></label>
        {pending > 0 && <p className="muted">{pending} pending {pending === 1 ? 'schedule' : 'schedules'}</p>}
        <section className="profile-details-section">
          <h3>Basic details</h3>
          <div className="profile-details">
            {standard.map(field => <label key={field.id} className={field.label === 'Bio' ? 'profile-bio' : undefined}>
              {field.label}<FieldValue field={field} label={field.label} media={media} setValue={value => update(field, { value })} />
            </label>)}
          </div>
        </section>
        <section className="profile-details-section">
          <h3>Website template details</h3>
          <p className="muted">Save the values you want AI to copy into the form. Leave any field you don’t use blank.</p>
          {templateProfileSections.map((section, index) => <details className="profile-template-section" key={section.title} open={index === 0 || undefined}>
            <summary>{section.title}</summary>
            <div className="profile-details">
              {sectionFields(details, section.fields).map(field => <label key={field.id}
                className={['Post body', 'Posting locations', 'Intimate activities'].includes(field.label) ? 'profile-bio' : undefined}>
                {field.label}<FieldValue field={field} label={field.label} media={media}
                  choices={templateProfileChoices[field.label]} setValue={value => update(field, { value })} />
                {templateProfileHints[field.label] && <small className="muted">{templateProfileHints[field.label]}</small>}
              </label>)}
            </div>
          </details>)}
        </section>
        <section className="profile-photo-section">
          <div className="profile-section-heading"><h3>Photos</h3><span className="muted">{photoCount} of {images.length} added</span></div>
          <div className="profile-photos">
            {images.map(field => {
              const uploaded = uploads.get(field.id)
              const asset = byId.get(field.value)
              const file = uploaded ?? asset?.file
              return <div className="profile-photo" key={field.id} role="group" aria-label={field.label}>
                <strong>{field.label}</strong>
                <label className="profile-photo-drop upload" data-dragging={draggingPhoto === field.id}
                  onDragEnter={event => {
                    if (!busy && event.dataTransfer.types.includes('Files')) setDraggingPhoto(field.id)
                  }}
                  onDragOver={event => {
                    if (!event.dataTransfer.types.includes('Files')) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = busy ? 'none' : 'copy'
                  }}
                  onDragLeave={() => setDraggingPhoto(previous => previous === field.id ? undefined : previous)}
                  onDrop={event => {
                    event.preventDefault()
                    setDraggingPhoto(undefined)
                    selectPhoto(field.id, event.dataTransfer.files)
                  }}>
                  {file ? <>
                    <MediaPreview file={file} />
                    <span className="profile-photo-replace">Replace photo</span>
                  </> : <span className="profile-photo-empty">
                    <ImagePlus size={22} aria-hidden="true" />
                    <strong>Choose or drop an image</strong>
                  </span>}
                  <input type="file" accept={acceptImages} aria-label={`${file ? 'Replace' : 'Upload'} ${field.label}`} onChange={event => {
                    selectPhoto(field.id, event.target.files)
                    event.target.value = ''
                  }} />
                </label>
                {photoError?.fieldId === field.id && <p className="notice error" role="alert">{photoError.message}</p>}
                <FieldValue field={{ ...field, value: uploaded ? '' : field.value }} label={`Saved image for ${field.label}`} media={media}
                  setValue={value => { clearUpload(field.id); update(field, { value }) }} />
                {asset && !uploaded && <MediaAsset item={asset} />}
                {file && <button type="button" className="link-button" onClick={() => {
                  clearUpload(field.id)
                  update(field, { value: '' })
                }}>Remove photo</button>}
              </div>
            })}
          </div>
        </section>
        <section className="profile-details-section">
          <div className="profile-section-heading"><h3>Additional details</h3><button type="button" className="button secondary small"
            onClick={() => setDraft(previous => ({ ...previous, fields: [...previous.fields, profileField('', 'Text')] }))}><Plus size={15} />Add detail</button></div>
          {custom.map((field, index) => {
            const videoAsset = field.type === 'Video' ? byId.get(field.value) : undefined
            const video = uploads.get(field.id) ?? videoAsset?.file
            return <div className="field-editor" key={field.id}>
              <label>Field name<input aria-label={`Detail ${index + 1} name`} required value={field.label} onChange={event => update(field, { label: event.target.value })} /></label>
              <label>Type<select aria-label={`Detail ${index + 1} type`} value={field.type} onChange={event => {
                clearUpload(field.id)
                update(field, { type: event.target.value as TemplateField['type'], value: '' })
              }}>{fieldTypes.filter(type => type !== 'Image').map(type => <option key={type}>{type}</option>)}</select></label>
              <label>Saved value<FieldValue field={field} label={`Detail ${index + 1} value`} media={media}
                setValue={value => { clearUpload(field.id); update(field, { value }) }} /></label>
              <button type="button" className="icon-button danger" aria-label={`Remove detail ${index + 1}`} onClick={() => {
                clearUpload(field.id)
                setDraft(previous => ({ ...previous, fields: previous.fields.filter(item => item.id !== field.id) }))
              }}><Trash2 size={16} /></button>
              {field.type === 'Video' && <div className="profile-video">
                <label>Upload video<input type="file" accept="video/*" onChange={event => {
                  const file = event.target.files?.[0]
                  if (file) setUploads(previous => new Map(previous).set(field.id, file))
                }} /></label>
                {video && <MediaPreview file={video} />}
                {videoAsset && !uploads.has(field.id) && <MediaAsset item={videoAsset} />}
              </div>}
            </div>
          })}
        </section>
        {error && <p className="notice error" role="alert">{error}</p>}
      </fieldset>
      <div className="profile-dialog-actions">
        {initial && <button type="button" className="button secondary danger" disabled={busy} onClick={() => void removeProfile()}>Delete profile</button>}
        <button type="button" className="button secondary" disabled={busy} onClick={close}>Cancel</button>
        <button className="button primary" disabled={busy}>Save profile</button>
      </div>
    </form>
  </ProfileDialog>
}

function UnassignedMedia({ media, refresh, notify, close }: { media: Media[]; refresh: () => Promise<void>; notify: Notify; close: () => void }) {
  const [busy, setBusy] = useState(false)
  async function remove(item: Media) {
    if (!window.confirm(`Remove ${item.file.name} from the library?`)) return
    setBusy(true)
    try { await mediaStore.remove(item.id); await refresh() }
    catch (error) { notify(errorMessage(error), true) }
    finally { setBusy(false) }
  }
  return <ProfileDialog title="Unassigned media" busy={busy} close={close}>
    <div className="profile-dialog-content">
      {media.length ? <div className="profile-photos">
        {media.map(item => <div className="profile-photo" key={item.id}>
          <MediaPreview file={item.file} />
          <MediaAsset item={item} />
          <button className="link-button danger" disabled={busy} onClick={() => void remove(item)}>Delete file</button>
        </div>)}
      </div> : <Empty>No unassigned media.</Empty>}
    </div>
  </ProfileDialog>
}

export function Profiles({ records, media, refresh, notify }: {
  records: Template[]; media: Media[]; refresh: () => Promise<void>; notify: Notify
}) {
  const [modal, setModal] = useState<Modal>()
  const byId = new Map(media.map(item => [item.id, item]))
  const linked = new Set<string>()
  const rows = [...records].sort((a, b) => a.name.localeCompare(b.name)).map(profile => {
    const ids = new Set(profile.fields.filter(isMedia).map(field => field.value))
    const assets = [...ids].flatMap(id => {
      const item = byId.get(id)
      if (!item) return []
      linked.add(id)
      return [item]
    })
    return { profile, assets }
  })
  const unassigned = media.filter(item => !linked.has(item.id))
  const close = () => setModal(undefined)
  return <>
    <Heading title="Profiles" action={<button className="button primary" onClick={() => setModal({ kind: 'profile' })}><Plus size={18} />Add new profile</button>} />
    <section className="panel" aria-label="Saved profiles">
      {!rows.length && !unassigned.length && <Empty>No profiles saved.</Empty>}
      {rows.map(({ profile, assets }) => <button type="button" className="profile-row" aria-haspopup="dialog" key={profile.id} onClick={() => setModal({ kind: 'profile', profile })}>
        <strong>{profile.name}</strong><span className="profile-thumbnails">{assets.map(asset => <MediaThumbnail key={asset.id} item={asset} />)}</span>
      </button>)}
      {unassigned.length > 0 && <button type="button" className="profile-row" aria-haspopup="dialog" onClick={() => setModal({ kind: 'unassigned' })}>
        <strong>Unassigned media</strong><span className="profile-thumbnails">{unassigned.map(asset => <MediaThumbnail key={asset.id} item={asset} />)}</span>
      </button>}
    </section>
    {modal?.kind === 'profile' && <ProfileEditor initial={modal.profile} media={media} close={close} refresh={refresh} notify={notify} />}
    {modal?.kind === 'unassigned' && <UnassignedMedia media={unassigned} close={close} refresh={refresh} notify={notify} />}
  </>
}
