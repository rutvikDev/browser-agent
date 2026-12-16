import { useEffect, useState } from 'react'
import { errorMessage } from '../data'
import { imageFormats, modelPhotoFolderStore, validateMediaFile } from '../media'
import { isSequentialImageName } from './photoLibrary'

const extensionMime: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
}

function normalizedImageFile(file: File) {
  if (file.type && file.type !== 'application/octet-stream') return file
  const ext = /\.[^.]+$/.exec(file.name)?.[0]?.toLowerCase()
  const mime = ext ? extensionMime[ext] : undefined
  return mime ? new File([file], file.name, { type: mime, lastModified: file.lastModified }) : file
}

export function ModelPhotoPicker({ disabled, onSavingChange }: { disabled: boolean; onSavingChange: (saving: boolean) => void }) {
  const [folderName, setFolderName] = useState('')
  const [photoCount, setPhotoCount] = useState(0)
  const [sequentialCount, setSequentialCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let mounted = true
    void modelPhotoFolderStore.read().then(folder => {
      if (!mounted) return
      setFolderName(folder?.name ?? '')
      setPhotoCount(folder?.photos.length ?? 0)
      setSequentialCount(folder?.photos.filter(item => isSequentialImageName(item.file.name)).length ?? 0)
    }).catch(reason => { if (mounted) setError(errorMessage(reason)) })
      .finally(() => { if (mounted) setLoading(false) })
    return () => { mounted = false }
  }, [])

  async function saveFolder(files: File[]) {
    setError('')
    const name = files[0]?.webkitRelativePath.split('/')[0]
    if (!name) return
    const photos = files.flatMap(raw => {
      const file = normalizedImageFile(raw)
      if (!imageFormats.includes(file.type) || file.type === 'image/gif') return []
      try { validateMediaFile(file) }
      catch { return [] }
      return [{ file, path: raw.webkitRelativePath }]
    })
    if (!photos.length) {
      setError('The selected folder has no supported photos.')
      return
    }
    setSaving(true)
    onSavingChange(true)
    try {
      await modelPhotoFolderStore.save({ name, photos })
      setFolderName(name)
      setPhotoCount(photos.length)
      setSequentialCount(photos.filter(item => isSequentialImageName(item.file.name)).length)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setSaving(false)
      onSavingChange(false)
    }
  }

  return <div className="schedule-photo-picker">
    <label className="schedule-photo-input">Model pics <input type="file" multiple {...{ webkitdirectory: '' }}
      disabled={disabled || loading || saving} aria-describedby="model-photo-folder-notice" onChange={event => {
        const files = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        if (files.length) void saveFolder(files)
      }} /></label>
    <p id="model-photo-folder-notice" className="schedule-feedback">
      Select your all-models image folder. Only sequential numbered images (01.jpg, 02.jpg, …) in each model’s folder are uploaded: 3 random on Template 1 and the remaining on Template 2.
    </p>
    {saving ? <p className="schedule-feedback" role="status">Saving folder…</p> : folderName &&
      <p className="schedule-feedback" role="status">{folderName} is ready ({sequentialCount} sequential {sequentialCount === 1 ? 'image' : 'images'} of {photoCount}).</p>}
    {error && <p className="notice error" role="alert">{error}</p>}
  </div>
}
