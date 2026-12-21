import { useId, useMemo, useState } from 'react'
import { PhotoPreview, ProfileDialog } from '../components'
import { errorMessage } from '../data'
import { normalizedImageFile, type ModelPhotoFolder } from '../media'
import { maxPhotosPerTemplate, photosForModelFolder } from './photoLibrary'
import { prepareSelectedPhoto, type PreparedPhoto } from './templatePhotos'

export type TemplatePhotoReviewGroup = {
  model: string
  city: string
  slots: { key: string; number: 1 | 2; photos: PreparedPhoto[]; libraryError?: string }[]
}

export type TemplatePhotoSelections = Map<string, PreparedPhoto[]>
type PhotoFile = { file: File; path?: string }
const photoFormats = 'image/jpeg,image/png,image/webp,image/avif'

function TemplatePhotoBadge({ number }: { number: 1 | 2 }) {
  return <span className="template-photo-assignment" data-template={number} aria-hidden="true">{number}</span>
}

export function TemplatePhotoReview({ groups, folder, finish }: {
  groups: TemplatePhotoReviewGroup[]
  folder?: ModelPhotoFolder
  finish: (selection?: TemplatePhotoSelections) => void
}) {
  const [selections, setSelections] = useState(() => new Map(groups.flatMap(group => group.slots.map(slot => [slot.key, slot.photos]))))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [picker, setPicker] = useState<{ key: string; model: string; number: 1 | 2 }>()
  const [pickedPaths, setPickedPaths] = useState<Set<string>>(new Set())
  const assignmentId = useId()
  const missingPhotos = [...selections.values()].some(photos => !photos.length)
  const modelFolders = useMemo(() => {
    const files = (folder?.photos ?? []).map(({ file, path }) => ({ file, name: file.name, webkitRelativePath: path }))
    return new Map(groups.map(group => {
      const match = photosForModelFolder(files, group.model)
      const photos = match.folderFiles.map(({ file, webkitRelativePath }) => ({ file, path: webkitRelativePath }))
        .sort((left, right) => left.path.localeCompare(right.path, undefined, { numeric: true }))
      return [group.model, { path: match.folderPath, ambiguous: match.ambiguous, photos }]
    }))
  }, [folder, groups])

  function updatePhotos(key: string, photos: PreparedPhoto[]) {
    setSelections(previous => new Map(previous).set(key, photos))
  }

  function closePicker() {
    setPicker(undefined)
    setPickedPaths(new Set())
    setError('')
  }

  async function selectFiles(key: string, files: PhotoFile[], replace?: number) {
    if (!files.length || busy) return
    const current = selections.get(key) ?? []
    const kept = current.filter((_, index) => index !== replace)
    setError('')
    if (kept.length + files.length > maxPhotosPerTemplate) {
      setError(`Choose up to ${maxPhotosPerTemplate} photos per template.`)
      return
    }
    setBusy(true)
    try {
      const additions: PreparedPhoto[] = []
      const group = groups.find(item => item.slots.some(slot => slot.key === key))
      const sources = group && modelFolders.get(group.model)?.photos
      for (const { file, path } of files) {
        const photo = await prepareSelectedPhoto(normalizedImageFile(file), folder, path ? undefined : sources)
        additions.push({ ...photo, sourcePath: path ?? photo.sourcePath })
      }
      const next = replace === undefined ? [...current, ...additions] : current.map((photo, index) => index === replace ? additions[0] : photo)
      const fingerprints = next.flatMap(photo => photo.fingerprints)
      if (new Set(fingerprints).size !== fingerprints.length) throw new Error('This template already includes one of the selected photos.')
      updatePhotos(key, next)
      if (picker?.key === key) closePicker()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  if (picker) {
    const current = selections.get(picker.key) ?? []
    const modelFolder = modelFolders.get(picker.model)
    const group = groups.find(item => item.slots.some(slot => slot.key === picker.key))
    const assignedByPath = new Map<string, Set<1 | 2>>()
    for (const slot of group?.slots ?? []) for (const photo of selections.get(slot.key) ?? []) {
      if (!photo.sourcePath) continue
      const assigned = assignedByPath.get(photo.sourcePath) ?? new Set<1 | 2>()
      assigned.add(slot.number)
      assignedByPath.set(photo.sourcePath, assigned)
    }
    const available = maxPhotosPerTemplate - current.length
    const picked = modelFolder?.photos.filter(photo => pickedPaths.has(photo.path)) ?? []
    return <ProfileDialog key={picker.key} title={`Add photos to Template ${picker.number} for ${picker.model}`} busy={busy} close={closePicker}>
      <div className="template-photo-review">
        {modelFolder?.path && <h3 className="template-photo-folder-path">{modelFolder.path.split('/').join(' / ')}</h3>}
        {modelFolder?.photos.length ? <div className="template-photo-legend" aria-label="Photo assignment legend">
          <span><TemplatePhotoBadge number={1} /> Template 1</span>
          <span><TemplatePhotoBadge number={2} /> Template 2</span>
          <p className="schedule-feedback">Badges show which templates already use each photo.</p>
        </div> : null}
        {modelFolder?.photos.length ? <ul className="template-photo-folder-grid" aria-label={`Photos in ${modelFolder.path}`}>
          {modelFolder.photos.map(({ file, path }, index) => {
            const assigned = assignedByPath.get(path)
            const added = assigned?.has(picker.number) ?? false
            const checked = pickedPaths.has(path)
            const descriptionId = assigned ? `${assignmentId}-${index}` : undefined
            return <li key={path} data-assigned-templates={assigned && [...assigned].join(' ')}>
              <label className="profile-photo template-photo-option" data-selected={checked}>
                <span className="template-photo-badges">
                  {assigned?.has(1) && <TemplatePhotoBadge number={1} />}
                  {assigned?.has(2) && <TemplatePhotoBadge number={2} />}
                  {assigned && <span id={descriptionId} className="sr-only">Assigned to {[...assigned].map(number => `Template ${number}`).join(' and ')}</span>}
                </span>
                <PhotoPreview photo={file} name={file.name} lazy />
                <span className="template-photo-option-label">
                  <input type="checkbox" aria-label={file.name} aria-describedby={descriptionId} checked={checked || added}
                    disabled={busy || added || (!checked && pickedPaths.size >= available)} onChange={event => {
                      const selected = event.currentTarget.checked
                      setPickedPaths(previous => {
                        const next = new Set(previous)
                        if (selected) next.add(path)
                        else next.delete(path)
                        return next
                      })
                    }} />
                  <span className="template-photo-name" title={path}>{file.name}</span>
                </span>
                {added && <span className="schedule-feedback">Already added</span>}
              </label>
            </li>
          })}
        </ul> : <p className="schedule-feedback">{modelFolder?.ambiguous
          ? `Several saved folders match ${picker.model}.` : `No saved photo folder was found for ${picker.model}.`}</p>}
        {busy && <p role="status" className="schedule-feedback">Preparing selected photos…</p>}
        {error && <p role="alert" className="notice error">{error}</p>}
      </div>
      <div className="profile-dialog-actions">
        <p className="schedule-feedback" role="status">{picked.length} of {available} available slots selected</p>
        <label className="button secondary small">Browse files
          <input className="sr-only" type="file" multiple accept={photoFormats} disabled={busy || picked.length >= available}
            aria-label={`Browse photos for Template ${picker.number} for ${picker.model}`} onChange={event => {
              const files = Array.from(event.currentTarget.files ?? [], file => ({ file }))
              event.currentTarget.value = ''
              if (files.length) void selectFiles(picker.key, [...picked, ...files])
            }} />
        </label>
        <button type="button" className="button secondary small" disabled={busy} onClick={closePicker}>Back to review</button>
        <button type="button" className="button primary small" disabled={busy || !picked.length}
          onClick={() => void selectFiles(picker.key, picked)}>Add selected photos</button>
      </div>
    </ProfileDialog>
  }

  return <ProfileDialog title="Review template photos" busy={busy} close={() => finish()}>
    <div className="template-photo-review">
      <p>These photos will be used when the templates run.</p>
      {groups.map(group => <section key={group.slots[0].key} className="template-photo-group">
        <h3>{group.model} <span>· {group.city}</span></h3>
        <div className="template-photo-slots">
          {group.slots.map(slot => {
            const photos = selections.get(slot.key) ?? []
            const label = `Template ${slot.number} for ${group.model} in ${group.city}`
            return <section key={slot.key} className="template-photo-slot" aria-label={label}>
              <h4>Template {slot.number} <span>{photos.length}/{maxPhotosPerTemplate} photos</span></h4>
              {photos.length ? <ul className="template-photo-grid">
                {photos.map((photo, index) => <li className="profile-photo" key={photo.fingerprints[0]}>
                  <PhotoPreview photo={photo.blob} name={photo.name} />
                  <span className="template-photo-name" title={photo.name}>{photo.name}</span>
                  <div className="template-photo-actions">
                    <label className="link-button">Replace
                      <input className="sr-only" type="file" accept={photoFormats} disabled={busy}
                        aria-label={`Replace ${photo.name} in ${label}`} onChange={event => {
                          const files = Array.from(event.currentTarget.files ?? [], file => ({ file }))
                          event.currentTarget.value = ''
                          void selectFiles(slot.key, files, index)
                        }} />
                    </label>
                    <button type="button" className="link-button" disabled={busy} aria-label={`Remove ${photo.name} from ${label}`}
                      onClick={() => { setError(''); updatePhotos(slot.key, photos.filter((_, i) => i !== index)) }}>Remove</button>
                  </div>
                </li>)}
              </ul> : <p className="schedule-feedback">{slot.libraryError ?? 'No photos selected.'}</p>}
              {photos.length < maxPhotosPerTemplate && <button type="button" className="button secondary small" disabled={busy}
                aria-label={`Add photos to ${label}`} onClick={() => {
                  setError('')
                  setPicker({ key: slot.key, model: group.model, number: slot.number })
                }}>Add photos</button>}
            </section>
          })}
        </div>
      </section>)}
      {busy && <p role="status" className="schedule-feedback">Preparing selected photos…</p>}
      {error && <p role="alert" className="notice error">{error}</p>}
    </div>
    <div className="profile-dialog-actions">
      {missingPhotos && <p className="schedule-feedback">Add at least one photo to each new template.</p>}
      <button type="button" className="button secondary small" disabled={busy} onClick={() => finish()}>Cancel</button>
      <button type="button" className="button primary small" disabled={busy || missingPhotos} onClick={() => finish(selections)}>Apply photo choices</button>
    </div>
  </ProfileDialog>
}
