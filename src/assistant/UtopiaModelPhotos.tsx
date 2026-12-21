import { useState } from 'react'
import { PhotoPreview, ProfileDialog } from '../components'
import { errorMessage } from '../data'
import { normalizedImageFile, type ModelPhotoFolder, type UtopiaModelPhoto } from '../media'
import { photosForModelFolder } from './photoLibrary'
import { prepareSelectedPhoto } from './templatePhotos'
import type { UtopiaPhotoChoice, UtopiaPhotoChoices, UtopiaPhotoModel } from './utopiaPhotos'

function UtopiaPhotoDialog({ model, folder, choice, close, apply }: {
  model: UtopiaPhotoModel
  folder?: ModelPhotoFolder
  choice?: UtopiaPhotoChoice
  close: () => void
  apply: (photo?: UtopiaModelPhoto) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const files = (folder?.photos ?? []).map(({ file, path }) => ({ file, name: file.name, webkitRelativePath: path }))
  const album = photosForModelFolder(files, model.name)
  const sources = album.folderFiles.map(({ file, webkitRelativePath }) => ({ file, path: webkitRelativePath }))

  async function choose(file?: File, path?: string) {
    setBusy(true)
    setError('')
    try {
      const prepared = file && await prepareSelectedPhoto(normalizedImageFile(file), folder, path ? undefined : sources)
      await apply(prepared && { name: prepared.name, blob: prepared.blob, sourcePath: path ?? prepared.sourcePath })
      close()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  return <ProfileDialog title={`Choose one photo for ${model.name}`} busy={busy} close={close}>
    <div className="template-photo-review">
      {album.folderPath && <h3 className="template-photo-folder-path">{album.folderPath.split('/').join(' / ')}</h3>}
      {sources.length ? <ul className="template-photo-folder-grid" aria-label={`Saved photos for ${model.name}`}>
        {sources.map(({ file, path }) => <li key={path}>
          <button type="button" className="profile-photo template-photo-option utopia-photo-option" disabled={busy}
            data-selected={path === choice?.photo?.sourcePath} aria-pressed={path === choice?.photo?.sourcePath}
            aria-label={`Use ${file.name}`} onClick={() => void choose(file, path)}>
            <PhotoPreview photo={file} name={file.name} lazy />
            <span className="template-photo-name" title={file.name}>{file.name}</span>
          </button>
        </li>)}
      </ul> : <p className="schedule-feedback">{album.ambiguous ? `Several saved folders match ${model.name}.` : `No saved photo folder was found for ${model.name}.`}</p>}
      {busy && <p className="schedule-feedback" role="status">Updating photo…</p>}
      {error && <p className="notice error" role="alert">{error}</p>}
    </div>
    <div className="profile-dialog-actions">
      {choice?.manual && <button type="button" className="button secondary small" disabled={busy} onClick={() => void choose()}>Use automatic photo</button>}
      <label className="button primary small">Browse for one photo
        <input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp,image/avif" disabled={busy}
          onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void choose(file)
          }} />
      </label>
    </div>
  </ProfileDialog>
}

export function UtopiaModelPhotos({ models, choices, folder, loading, disabled, onPhotoChange }: {
  models: UtopiaPhotoModel[]
  choices: UtopiaPhotoChoices
  folder?: ModelPhotoFolder
  loading: boolean
  disabled: boolean
  onPhotoChange: (model: UtopiaPhotoModel, photo?: UtopiaModelPhoto) => Promise<void>
}) {
  const [editing, setEditing] = useState<UtopiaPhotoModel>()
  return <section className="panel schedule-models manual-run utopia-model-photos" aria-labelledby="utopia-model-photos-title">
    <div className="panel-head">
      <h2 id="utopia-model-photos-title">Draft photos</h2>
    </div>
    {models.length ? <ul className="utopia-photo-grid" aria-label="Utopia Guide model photos">
      {models.map(model => {
        const choice = choices.get(model.key)
        return <li key={model.key} className="schedule-photo-tray utopia-photo-choice">
          <div className="utopia-photo-thumbnail">
            {choice?.photo && <PhotoPreview photo={choice.photo.blob} name={choice.photo.name} />}
          </div>
          <div>
            <strong>{model.name}</strong>
            <p className="schedule-feedback">{choice?.photo ? (choice.manual ? 'Selected photo' : 'Automatic photo') :
              loading ? 'Checking photos…' : 'No front-facing photo found'}</p>
            <button type="button" className="button secondary small" disabled={disabled || loading}
              aria-label={`${choice?.photo ? 'Change' : 'Choose'} photo for ${model.name}`} onClick={() => setEditing(model)}>
              {choice?.photo ? 'Change photo' : 'Choose photo'}
            </button>
          </div>
        </li>
      })}
    </ul> : <p className="empty" role="status">{loading ? 'Loading scheduled models…' : 'No photos to review this week.'}</p>}
    {editing && <UtopiaPhotoDialog model={editing} choice={choices.get(editing.key)} folder={folder} close={() => setEditing(undefined)}
      apply={photo => onPhotoChange(editing, photo)} />}
  </section>
}
