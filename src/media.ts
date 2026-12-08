export type Media = { id: string; file: File }
const maxBytes = 100 * 1024 * 1024
export const imageFormats = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif']
const formats = [...imageFormats, 'video/mp4', 'video/webm', 'video/quicktime', 'video/ogg']

export function validateMediaFile(file: File) {
  if (!formats.includes(file.type)) throw new Error(`${file.name} uses an unsupported format.`)
  if (!file.size || file.size > maxBytes) throw new Error(`${file.name} must contain data and be no larger than 100 MB.`)
}

async function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('smart-browser-media', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('files', { keyPath: 'id' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function transact<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T>
function transact(mode: IDBTransactionMode, action: (store: IDBObjectStore) => void): Promise<void>
async function transact<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T> | void) {
  const db = await database()
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const transaction = db.transaction('files', mode)
      const request = action(transaction.objectStore('files'))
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

