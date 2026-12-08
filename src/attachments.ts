import type { TemplateField } from './data'
import { normalize, type PageField } from './form'
import type { Media } from './media'

export type ImageWrite = { key: number; files: string[] }
export type TemplateImage = { field: TemplateField; asset: Media }

export function templateImages(fields: TemplateField[], media: Media[]): TemplateImage[] {
  const assets = new Map(media.map(item => [item.id, item]))
  return fields.flatMap(field => {
    const asset = field.type === 'Image' && assets.get(field.value)
    return asset && asset.file.size > 0 && asset.file.type.startsWith('image/') ? [{ field, asset }] : []
  })
}

function acceptedFormats(accept: string) {
  return accept.toLowerCase().split(',').map(value => value.trim()).filter(Boolean)
}

export function compatibleImages(field: PageField, images: TemplateImage[]) {
  if (!field.upload || field.filled) return []
  const formats = acceptedFormats(field.upload.accept)
  return images.filter(({ asset: { file } }) => !formats.length || formats.some(format =>
    format.startsWith('.') ? file.name.toLowerCase().endsWith(format) :
      format === file.type || (format.endsWith('/*') && file.type.startsWith(format.slice(0, -1)))))
}

const photoNames = [
  ['headshot', 'head shot', 'casting headshot', 'thumbnail headshot', 'profile photo', 'profile image', 'profile picture', 'image 1', 'photo 1'],
  ['portrait', 'waist up portrait', 'mid length photo', 'featured portrait', 'image 2', 'photo 2'],
  ['full length photo', 'full length', 'full body photo', 'full body', 'full figure photo', 'head to toe photo', 'image 3', 'photo 3'],
]

export function namedImageFields(field: PageField, fields: TemplateField[]) {
  const names = [field.label, field.name, field.id].map(name => normalize(name).replace(/^upload (your )?/, ''))
  const imageFields = fields.filter(item => item.type === 'Image')
  const exact = imageFields.filter(item => names.includes(normalize(item.label)))
  if (exact.length) return exact
  const roles = photoNames.filter(group => names.some(name => group.includes(name)))
  if (roles.length) return imageFields.filter(item => roles.some(group => group.includes(normalize(item.label))))
}

export function suggestImages(field: PageField, images: TemplateImage[]) {
  const candidates = compatibleImages(field, images)
  if (!field.upload || !candidates.length) return []
  const named = namedImageFields(field, images.map(image => image.field))
  if (named) return named.length === 1 && candidates.some(image => image.field.id === named[0].id) ? [named[0].id] : []
  const names = [field.label, field.name, field.id].map(normalize)
  const formats = acceptedFormats(field.upload.accept)
  const expectsImages = names.some(name => /\b(images?|photos?|pictures?)\b/.test(name)) ||
    (formats.length > 0 && formats.every(format => /^image\/|^\.(jpe?g|png|gif|webp|avif)$/.test(format)))
  if (!expectsImages || (!field.upload.multiple && candidates.length !== 1)) return []
  return candidates.map(({ field }) => field.id)
}

export function planImageWrites(fields: PageField[], images: TemplateImage[], mapping: Record<number, string[]>): ImageWrite[] {
  return fields.flatMap(field => {
    const selected = mapping[field.key] ?? []
    const matches = compatibleImages(field, images).filter(item => selected.includes(item.field.id))
    const files = [...new Set(matches.map(item => item.asset.id))]
    return files.length ? [{ key: field.key, files }] : []
  })
}

type ImageInfo = { id: string; name: string; type: string; size: number; lastModified: number }
type Chunk = { info: ImageInfo; base64: string }
type Transfer = { files: Map<string, { info: ImageInfo; parts: ArrayBuffer[]; received: number }>; timer: number }
export type ImageTransferScope = typeof globalThis & { __smartBrowserImages?: Map<string, Transfer> }

// This function runs in the target document's isolated extension world.
function stageImage(url: string, id: string, chunk: Chunk | null) {
  const scope = globalThis as ImageTransferScope
  const transfers = scope.__smartBrowserImages ??= new Map()
  const current = transfers.get(id)
  if (!chunk) {
    if (current) clearTimeout(current.timer)
    transfers.delete(id)
    return true
  }
  if (location.href !== url) return false
  if (current) clearTimeout(current.timer)
  const files = current?.files ?? new Map()
  transfers.set(id, { files, timer: window.setTimeout(() => transfers.delete(id), 120000) })
  const { info, base64 } = chunk
  const file = files.get(info.id) ?? { info, parts: [], received: 0 }
  const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0))
  file.parts.push(bytes.buffer)
  file.received += bytes.length
  files.set(info.id, file)
  return true
}

function encodeChunk(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1])
    reader.onerror = () => reject(reader.error ?? new Error('The image could not be read.'))
    reader.readAsDataURL(blob)
  })
}

export async function withStagedImages<T>(target: chrome.scripting.InjectionTarget, url: string, assets: Media[], apply: (id?: string) => Promise<T>) {
  if (!assets.length) return apply()
  const transferId = crypto.randomUUID()
  const chunkSize = 1024 * 1024
  try {
    for (const { id, file } of assets) {
      const info = { id, name: file.name, type: file.type, size: file.size, lastModified: file.lastModified }
      for (let offset = 0; offset < file.size; offset += chunkSize) {
        const base64 = await encodeChunk(file.slice(offset, offset + chunkSize))
        const [result] = await chrome.scripting.executeScript({ target, func: stageImage, args: [url, transferId, { info, base64 }] })
        if (!result?.result) throw new Error('The form changed while preparing images. Start a new workflow.')
      }
    }
    return await apply(transferId)
  } finally {
    await chrome.scripting.executeScript({ target, func: stageImage, args: [url, transferId, null] }).catch(() => undefined)
  }
}
