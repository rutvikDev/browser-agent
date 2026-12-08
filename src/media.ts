export type Media = { id: string; file: File }
const maxBytes = 100 * 1024 * 1024
const formats = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif', 'video/mp4', 'video/webm', 'video/quicktime', 'video/ogg']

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
    if (!formats.includes(file.type)) throw new Error(`${file.name} uses an unsupported format.`)
    if (!file.size || file.size > maxBytes) throw new Error(`${file.name} must contain data and be no larger than 100 MB.`)
    return transact('readwrite', store => store.add({ id: crypto.randomUUID(), file }))
  },
  saveBatch(items: Media[]) {
    return transact('readwrite', store => {
      for (const item of items) store.put(item)
    })
  },
  remove: (id: string) => transact('readwrite', store => store.delete(id)),
}

export function sizeLabel(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}
