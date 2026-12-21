import { imageFormats, modelPhotoFolderStore, validateMediaFile, type ModelPhotoFolder } from '../media'
import { defaultPhotosPerTemplate, isPrivateDocPath, photosForModelFolder, shuffleItems } from './photoLibrary'

export type PreparedPhoto = { name: string; blob: Blob; fingerprints: string[]; sourcePath?: string }
export type AttachPhotoResult = { attached: number; attachFailed: number; skippedNoSlot: number }
export type ModelPhotos = { photos: PreparedPhoto[]; candidateCount: number; libraryError?: string; requireAll?: boolean }

async function digest(blob: Blob) {
  const bytes = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('')
}

async function toJpegBlob(file: File): Promise<Blob | undefined> {
  if (file.type === 'image/jpeg' && file.size > 0) return file
  const image = await createImageBitmap(file)
  try {
    const canvas = new OffscreenCanvas(image.width, image.height)
    const context = canvas.getContext('2d')
    if (!context) return
    context.drawImage(image, 0, 0)
    return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
  } finally {
    image.close()
  }
}

export async function prepareSelectedPhoto(file: File, folder?: ModelPhotoFolder, sources?: { file: File; path: string }[]): Promise<PreparedPhoto> {
  if (!imageFormats.includes(file.type) || file.type === 'image/gif') throw new Error(`${file.name} uses an unsupported photo format.`)
  if (isPrivateDocPath(file.name)) throw new Error('Choose a template photo instead of an ID or verification image.')
  validateMediaFile(file)
  const hash = await digest(file)
  for (const saved of folder?.photos ?? []) {
    if (saved.path.split('/').some(isPrivateDocPath) && saved.file.size === file.size && await digest(saved.file) === hash) {
      throw new Error('This file matches an ID or verification image in Model pics.')
    }
  }
  if (file.type === 'image/jpeg') (await createImageBitmap(file)).close()
  const blob = await toJpegBlob(file)
  if (!blob) throw new Error(`Could not prepare ${file.name} for upload.`)
  let sourcePath: string | undefined
  for (const source of sources ?? []) {
    if (source.file.size === file.size && await digest(source.file) === hash) {
      sourcePath = source.path
      break
    }
  }
  return { name: file.name, blob, fingerprints: [hash], sourcePath }
}

/**
 * Loads sequentially numbered photos (01.jpg, 02.jpg, ...) from the matched model folder
 * in Model pics, validates readability, removes exact duplicates, and shuffles them so
 * photos can be split cleanly between templates (up to 4 each, or shared if fewer than 4 exist).
 */
export async function loadModelPhotos(modelName: string, preloadedFolder?: ModelPhotoFolder, {
  limit = defaultPhotosPerTemplate * 2, acceptFrontView,
}: { limit?: number; acceptFrontView?: (photo: Blob) => Promise<boolean> } = {}): Promise<ModelPhotos> {
  const empty: ModelPhotos = { photos: [], candidateCount: 0 }
  try {
    const folder = preloadedFolder ?? await modelPhotoFolderStore.read()
    if (!folder) return { ...empty, libraryError: 'Choose the Model pics folder before preparing templates.' }
    const files = folder.photos.map(({ file, path }) => ({ file, name: file.name, webkitRelativePath: path }))
    const { candidates, folderFileCount, ambiguous, privateFiles } = photosForModelFolder(files, modelName)
    if (ambiguous) return { ...empty, libraryError: `Several folders match ${modelName}. Choose a folder with one subfolder per model.` }
    const marked = acceptFrontView ? photosForModelFolder(files, modelName, true).candidates : []
    const ordered = [...new Set([...shuffleItems(marked), ...shuffleItems(candidates)])]
    if (!ordered.length) {
      return {
        ...empty,
        libraryError: folderFileCount
          ? `No sequential numbered images (01.jpg, 02.jpg, …) were found for ${modelName} in Model pics.`
          : `No photos matched the folder for ${modelName}.`,
      }
    }

    const seenDigests = new Set<string>()
    for (const { file } of privateFiles) {
      try { seenDigests.add(await digest(file)) }
      catch { /* Skip unreadable private file. */ }
    }

    const prepared: PreparedPhoto[] = []
    let unreadable = 0
    for (const { file, webkitRelativePath } of ordered) {
      if (prepared.length >= limit) break
      if (acceptFrontView && /(?:^|[\\/ _-])(?:back|rear|backside)(?:$|[\\/ _-])/i.test(webkitRelativePath)) continue
      try {
        const hash = await digest(file)
        if (seenDigests.has(hash)) continue
        const blob = await toJpegBlob(file)
        if (!blob) continue
        seenDigests.add(hash)
        if (acceptFrontView && !await acceptFrontView(blob)) continue
        prepared.push({ name: file.name, blob, fingerprints: [hash], sourcePath: webkitRelativePath })
      } catch {
        unreadable++
      }
    }

    if (!prepared.length) {
      return {
        ...empty,
        libraryError: unreadable
          ? `Could not read the sequential photos for ${modelName}. Re-select the Model pics folder and try again.`
          : `No eligible sequential photos were found for ${modelName} in Model pics.`,
      }
    }

    return { photos: prepared, candidateCount: prepared.length }
  } catch (error) {
    return { ...empty, libraryError: error instanceof Error ? error.message : 'The saved photo selection could not be loaded.' }
  }
}

export async function attachTemplatePhotos(tabId: number, photos: readonly PreparedPhoto[]): Promise<AttachPhotoResult> {
  let attached = 0
  let attachFailed = 0
  let skippedNoSlot = 0
  for (const item of photos) {
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = reject
      reader.readAsDataURL(item.blob)
    })
    const baseName = item.name.replace(/\.[^.]+$/, '')
    const uploadName = baseName + '-' + (item.fingerprints[0]?.slice(0, 10) ?? 'photo') + '.jpg'
    const [upload] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [uploadName, data],
      func: async (name: string, encoded: string) => {
        const path = location.pathname.replace(/\/$/, '')
        const params = new URLSearchParams(location.search)
        if (location.origin !== 'https://skipthegames.com' || path !== '/account/create_your_post' ||
          params.get('new') !== 'true' || params.has('template_id')) return 'invalid-page'
        if ([...document.querySelectorAll<HTMLFormElement>('form[data-assistant-photo]')].some(form =>
          form.dataset.assistantPhoto === name && form.querySelector('img.preview'))) return 'attached'
        const ajaxForm = (control: HTMLInputElement) => {
          const form = control.closest('form')
          return form && /\/ws\/ajaximage\b/.test(form.getAttribute('action') ?? '') ? form : undefined
        }
        const inputs = [...document.querySelectorAll<HTMLInputElement>('input[type=file]')].filter(input =>
          !input.disabled &&
          (input.getClientRects().length > 0 || Boolean(ajaxForm(input)?.getClientRects().length)) &&
          (!input.accept || /image|\.(?:jpe?g|png|webp|avif)/i.test(input.accept)))
        const hasPreview = (control: HTMLInputElement) => Boolean(control.closest('form')?.querySelector('img.preview'))
        if (inputs.some(input => !ajaxForm(input) && Array.from(input.files ?? []).some(file => file.name === name))) return 'attached'
        const input = inputs.find(control =>
          ajaxForm(control)
            ? !hasPreview(control) && !ajaxForm(control)?.querySelector('img[src*="loader.gif"]')
            : !control.files?.length)
        if (!input) return 'no-slot'
        if (!encoded.startsWith('data:image/jpeg;base64,')) return 'failed'
        const bytes = Uint8Array.from(atob(encoded.slice(encoded.indexOf(',') + 1)), char => char.charCodeAt(0))
        const transfer = new DataTransfer()
        transfer.items.add(new File([bytes], name, { type: 'image/jpeg' }))
        input.files = transfer.files
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
        const form = ajaxForm(input)
        if (form) {
          const deadline = Date.now() + 15000
          while (Date.now() < deadline) {
            if (form.querySelector('img.preview')) {
              form.dataset.assistantPhoto = name
              return 'attached'
            }
            if (!form.querySelector('img[src*="loader.gif"]') && Date.now() > deadline - 14200) {
              await new Promise(resolve => setTimeout(resolve, 250))
              if (!form.querySelector('img.preview')) return 'failed'
              form.dataset.assistantPhoto = name
              return 'attached'
            }
            await new Promise(resolve => setTimeout(resolve, 200))
          }
          if (!form.querySelector('img.preview')) return 'failed'
          form.dataset.assistantPhoto = name
          return 'attached'
        }
        await new Promise(resolve => setTimeout(resolve, 150))
        return input.files?.length && input.files[0]?.name === name ? 'attached' : 'failed'
      },
    })
    if (upload?.result === 'attached') attached++
    else if (upload?.result === 'no-slot') skippedNoSlot++
    else attachFailed++
  }
  return { attached, attachFailed, skippedNoSlot }
}
