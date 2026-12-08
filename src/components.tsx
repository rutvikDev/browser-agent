import { useEffect, useState, type ReactNode } from 'react'
import { ArrowDownToLine, Image, Video, X } from 'lucide-react'
import type { Media } from './media'
import type { Status } from './data'

export function Heading({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <header className="page-heading"><div><h1>{title}</h1><p>{description}</p></div>{action}</header>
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

export function MediaAsset({ item, preview = false }: { item: Media; preview?: boolean }) {
  const [url, setUrl] = useState('')
  const image = item.file.type.startsWith('image/')
  const Icon = image ? Image : Video
  useEffect(() => {
    const objectUrl = URL.createObjectURL(item.file)
    setUrl(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [item.file])
  return <>
    {preview && <div className="media-preview">
      {url && (image ? <img src={url} alt={item.file.name} /> : <video src={url} aria-label={item.file.name} controls preload="metadata" />)}
    </div>}
    <a className="button secondary small" href={url || undefined} download={item.file.name}>
      {preview ? <ArrowDownToLine size={16} /> : <Icon size={16} />}{preview ? 'Download' : item.file.name}
    </a>
  </>
}
