export type Media = { id: string; file: File }
const maxBytes = 100 * 1024 * 1024
export const imageFormats = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif']
const formats = [...imageFormats, 'video/mp4', 'video/webm', 'video/quicktime', 'video/ogg']
const imageExtensionMime: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
}

export function normalizedImageFile(file: File) {
  if (file.type && file.type !== 'application/octet-stream') return file
  const extension = /\.[^.]+$/.exec(file.name)?.[0]?.toLowerCase()
  const mime = extension ? imageExtensionMime[extension] : undefined
  return mime ? new File([file], file.name, { type: mime, lastModified: file.lastModified }) : file
}

export function validateMediaFile(file: File) {
  if (!formats.includes(file.type)) throw new Error(`${file.name} uses an unsupported format.`)
  if (!file.size || file.size > maxBytes) throw new Error(`${file.name} must contain data and be no larger than 100 MB.`)
}

async function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('smart-browser-media', 2)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' })
      db.createObjectStore('modelPhotos')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function transact<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>, storeName?: string): Promise<T>
function transact(mode: IDBTransactionMode, action: (store: IDBObjectStore) => void, storeName?: string): Promise<void>
async function transact<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T> | void, storeName = 'files') {
  const db = await database()
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const transaction = db.transaction(storeName, mode)
      const request = action(transaction.objectStore(storeName))
      transaction.oncomplete = () => resolve(request?.result)
      transaction.onabort = () => reject(transaction.error ?? new Error('Media storage operation was cancelled.'))
    })
  } finally {
    db.close()
  }
}

export const mediaStore = {
  list: () => transact<Media[]>('readonly', store => store.getAll()),
  add(file: File) {
    validateMediaFile(file)
    return transact('readwrite', store => store.add({ id: crypto.randomUUID(), file }))
  },
  saveBatch(items: Media[]) {
    return transact('readwrite', store => {
      for (const item of items) store.put(item)
    })
  },
  remove: (id: string) => transact('readwrite', store => store.delete(id)),
}

export type ModelPhotoFolder = { name: string; photos: { file: File; path: string }[] }

const modelPhotoFolderKey = ['folder']
export const modelPhotoFolderStore = {
  read: () => transact<ModelPhotoFolder | undefined>('readonly', store => store.get(modelPhotoFolderKey), 'modelPhotos'),
  save(folder: ModelPhotoFolder) {
    return transact('readwrite', store => store.put(folder, modelPhotoFolderKey), 'modelPhotos')
  },
  clear: () => transact('readwrite', store => store.clear(), 'modelPhotos'),
}

export type UtopiaModelPhoto = { name: string; blob: Blob; sourcePath?: string }
export const utopiaModelPhotoStore = {
  read(model: string) {
    return transact<UtopiaModelPhoto | undefined>('readonly', store => store.get(['utopia-photo', model]), 'modelPhotos')
  },
  save(model: string, photo?: UtopiaModelPhoto) {
    return transact('readwrite', store => {
      const key = ['utopia-photo', model]
      if (photo) store.put(photo, key)
      else store.delete(key)
    }, 'modelPhotos')
  },
}

export async function clearMediaDatabase() {
  if (typeof indexedDB === 'undefined') return
  await new Promise<void>(resolve => {
    const request = indexedDB.deleteDatabase('smart-browser-media')
    const done = () => resolve()
    request.onsuccess = done
    request.onerror = done
    request.onblocked = done
    setTimeout(done, 1500)
  })
}
