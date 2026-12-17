import { useEffect, useState } from 'react'
import { Image as ImageIcon } from 'lucide-react'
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
  const [loading, setLoading] = useState(true)
  const [photoCount, setPhotoCount] = useState(0)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    void modelPhotoFolderStore.read().then(folder => {
      if (active) setPhotoCount(folder?.photos.length ?? 0)
    }).catch(reason => {
      if (active) setError(errorMessage(reason))
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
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
      setPhotoCount(photos.length)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setSaving(false)
      onSavingChange(false)
    }
  }

  return <div className="schedule-photo-picker">
    <label className="button secondary small focus-within:outline">
      <ImageIcon size={23} aria-hidden="true" /> Choose model photos
      <input className="sr-only" type="file" multiple {...{ webkitdirectory: '' }}
        disabled={disabled || loading || saving} onChange={event => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          if (files.length) void saveFolder(files)
        }} />
    </label>
    <span className="schedule-feedback" role="status">{saving ? 'Saving photos…' : photoCount > 0 ? `${photoCount} ${photoCount === 1 ? 'photo' : 'photos'} saved` : ''}</span>
    {error && <p className="notice error" role="alert">{error}</p>}
  </div>
}
