import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Image, Video, X } from 'lucide-react'
import type { Media } from './media'
import type { Status } from './data'

export function Heading({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return <header className="page-heading"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{action}</header>
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>
}

export function StatusBadge({ status }: { status: Status }) {
  return <span className={`badge ${status.toLowerCase().replaceAll(' ', '-')}`}><i />{status}</span>
}

export function Editor({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return <section className="panel editor" aria-label={title}>
    <div className="panel-head"><h2>{title}</h2><button className="icon-button" onClick={onClose} aria-label="Close editor"><X size={18} /></button></div>
    {children}
  </section>
}

export function ProfileDialog({ title, busy, close, children }: { title: string; busy?: boolean; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  return <dialog ref={dialog} className="panel profile-dialog" aria-labelledby={titleId} onCancel={event => {
    event.preventDefault()
    if (!busy) close()
  }}>
    <div className="panel-head"><h2 id={titleId}>{title}</h2><button type="button" className="icon-button" disabled={busy} onClick={close} aria-label="Close dialog"><X size={18} /></button></div>
    {children}
  </dialog>
}

function useMediaUrl(file: Blob) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file)
    setUrl(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [file])
  return url
}

export function PhotoPreview({ photo, name, lazy = false }: { photo: Blob; name: string; lazy?: boolean }) {
  const url = useMediaUrl(photo)
  return <img className="profile-media-preview" src={url || undefined} alt={name} loading={lazy ? 'lazy' : undefined} />
}

export function MediaAsset({ item }: { item: Media }) {
  const url = useMediaUrl(item.file)
  const Icon = item.file.type.startsWith('image/') ? Image : Video
  return <a className="button secondary small" href={url || undefined} download={item.file.name}><Icon size={16} />{item.file.name}</a>
}

export function MediaThumbnail({ item }: { item: Media }) {
  const url = useMediaUrl(item.file)
  return item.file.type.startsWith('image/')
    ? <img className="profile-thumbnail" src={url || undefined} alt="" loading="lazy" />
    : <span className="profile-thumbnail profile-video-icon"><Video size={18} aria-hidden="true" /></span>
}

export function MediaPreview({ file }: { file: File }) {
  const url = useMediaUrl(file)
  return file.type.startsWith('image/')
    ? <img className="profile-media-preview" src={url || undefined} alt={file.name} />
    : <video className="profile-media-preview" src={url || undefined} aria-label={file.name} controls preload="metadata" />
}
