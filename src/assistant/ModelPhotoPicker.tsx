import { useState } from 'react'
import { errorMessage } from '../data'
import { imageFormats, modelPhotoFolderStore, validateMediaFile } from '../media'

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
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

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
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setSaving(false)
      onSavingChange(false)
    }
  }

  return <div className="schedule-photo-picker">
    <label className="button secondary small focus-within:outline">
      Choose model photos
      <input className="sr-only" type="file" multiple {...{ webkitdirectory: '' }}
        disabled={disabled || saving} onChange={event => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          if (files.length) void saveFolder(files)
        }} />
    </label>
    {error && <p className="notice error" role="alert">{error}</p>}
  </div>
}
