export const EXECUTION_STATUS_CHANNEL = 'execution-status'
export const EXECUTION_STATUS_STORAGE_KEY = 'execution-status-entries'
export const TERMINAL_STATUS_RETENTION_MS = 12_000
export const MAX_EXECUTION_STATUS_ENTRIES = 12

export type ExecutionPhase = 'running' | 'completed' | 'failed' | 'cancelled'

export type ExecutionStatusEntry = {
  operationId: string
  workflow: string
  message: string
  phase: ExecutionPhase
  updatedAt: number
}

export type ExecutionStatusMessage =
  | { channel: typeof EXECUTION_STATUS_CHANNEL; entry: ExecutionStatusEntry }
  | { channel: typeof EXECUTION_STATUS_CHANNEL; removeId: string }

const STATUS_STORAGE_LOCK = 'execution-status-storage-lock'
const localCache = new Map<string, ExecutionStatusEntry>()
const inProcessLocks = new Map<string, Promise<unknown>>()
let lastPublishedAt = 0

function statusSnapshotSignature(entries: readonly ExecutionStatusEntry[]): string {
  return entries.map(item => `${item.operationId}\0${item.workflow}\0${item.message}\0${item.phase}\0${item.updatedAt}`).join('\n')
}

async function withStatusLock<T>(task: () => Promise<T>): Promise<T> {
  if (globalThis.navigator?.locks) {
    return navigator.locks.request(STATUS_STORAGE_LOCK, task)
  }
  const previous = inProcessLocks.get(STATUS_STORAGE_LOCK) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  const tail = previous.then(() => gate, () => gate)
  inProcessLocks.set(STATUS_STORAGE_LOCK, tail)
  await previous.catch(() => undefined)
  try {
    return await task()
  } finally {
    release()
    if (inProcessLocks.get(STATUS_STORAGE_LOCK) === tail) {
      inProcessLocks.delete(STATUS_STORAGE_LOCK)
    }
  }
}

function getSessionStorage() {
  return globalThis.chrome?.storage?.session ?? globalThis.chrome?.storage?.local
}

export function pruneExecutionStatuses(
  entries: readonly ExecutionStatusEntry[],
  now = Date.now(),
  retentionMs = TERMINAL_STATUS_RETENTION_MS,
): ExecutionStatusEntry[] {
  const valid = entries.filter(item =>
    item &&
    typeof item.operationId === 'string' &&
    typeof item.workflow === 'string' &&
    typeof item.message === 'string' &&
    typeof item.updatedAt === 'number' &&
    (item.phase === 'running' || now - item.updatedAt < retentionMs),
  )
  const running = valid.filter(item => item.phase === 'running').sort((a, b) => a.updatedAt - b.updatedAt)
  const terminal = valid.filter(item => item.phase !== 'running').sort((a, b) => b.updatedAt - a.updatedAt)
  return [...running, ...terminal].slice(0, MAX_EXECUTION_STATUS_ENTRIES)
}

function applyEntryToList(entries: readonly ExecutionStatusEntry[], entry: ExecutionStatusEntry, now = entry.updatedAt) {
  const next = entries.filter(item => item.operationId !== entry.operationId)
  next.push(entry)
  return pruneExecutionStatuses(next, now)
}

export async function readExecutionStatuses(now = Date.now()): Promise<ExecutionStatusEntry[]> {
  const storage = getSessionStorage()
  if (!storage) {
    return pruneExecutionStatuses([...localCache.values()], now)
  }
  const data = await storage.get(EXECUTION_STATUS_STORAGE_KEY).catch(() => ({})) as Record<string, unknown>
  const raw = data[EXECUTION_STATUS_STORAGE_KEY]
  if (!Array.isArray(raw)) return []
  const pruned = pruneExecutionStatuses(raw as ExecutionStatusEntry[], now)
  for (const item of pruned) localCache.set(item.operationId, item)
  return pruned
}

export async function publishExecutionStatus(input: {
  operationId: string
  workflow: string
  message: string
  phase: ExecutionPhase
  updatedAt?: number
}): Promise<ExecutionStatusEntry> {
  const workflow = input.workflow.trim()
  const message = input.message.trim()
  const cached = localCache.get(input.operationId)
  if (cached && cached.workflow === workflow && cached.message === message && cached.phase === input.phase) {
    return cached
  }

  const updatedAt = input.updatedAt ?? Math.max(Date.now(), lastPublishedAt + 1)
  lastPublishedAt = Math.max(lastPublishedAt, updatedAt)

  const entry: ExecutionStatusEntry = {
    operationId: input.operationId,
    workflow,
    message,
    phase: input.phase,
    updatedAt,
  }
  localCache.set(entry.operationId, entry)

  if (typeof globalThis.chrome?.runtime?.sendMessage === 'function') {
    void chrome.runtime.sendMessage({ channel: EXECUTION_STATUS_CHANNEL, entry } satisfies ExecutionStatusMessage)
      ?.catch?.(() => undefined)
  }

  const storage = getSessionStorage()
  if (storage) {
    await withStatusLock(async () => {
      const data = await storage.get(EXECUTION_STATUS_STORAGE_KEY).catch(() => ({})) as Record<string, unknown>
      const existing = Array.isArray(data[EXECUTION_STATUS_STORAGE_KEY])
        ? (data[EXECUTION_STATUS_STORAGE_KEY] as ExecutionStatusEntry[])
        : []
      const current = existing.find(item => item.operationId === entry.operationId)
      if (current && current.updatedAt > entry.updatedAt) {
        localCache.set(current.operationId, current)
        return
      }
      const next = applyEntryToList(existing, entry, entry.updatedAt)
      await storage.set({ [EXECUTION_STATUS_STORAGE_KEY]: next }).catch(() => undefined)
    })
  }

  return entry
}

export async function clearExecutionStatus(operationId: string): Promise<void> {
  localCache.delete(operationId)
  if (typeof globalThis.chrome?.runtime?.sendMessage === 'function') {
    void chrome.runtime.sendMessage({ channel: EXECUTION_STATUS_CHANNEL, removeId: operationId } satisfies ExecutionStatusMessage)
      ?.catch?.(() => undefined)
  }
  const storage = getSessionStorage()
  if (!storage) return
  await withStatusLock(async () => {
    const data = await storage.get(EXECUTION_STATUS_STORAGE_KEY).catch(() => ({})) as Record<string, unknown>
    const existing = Array.isArray(data[EXECUTION_STATUS_STORAGE_KEY])
      ? (data[EXECUTION_STATUS_STORAGE_KEY] as ExecutionStatusEntry[])
      : []
    const next = existing.filter(item => item.operationId !== operationId)
    await storage.set({ [EXECUTION_STATUS_STORAGE_KEY]: next }).catch(() => undefined)
  })
}

export function subscribeExecutionStatuses(onUpdate: (entries: ExecutionStatusEntry[]) => void): () => void {
  let mounted = true
  let entries: ExecutionStatusEntry[] = []
  let lastSignature = ''
  let cleanupTimer: ReturnType<typeof setTimeout> | undefined

  const scheduleCleanup = (list: ExecutionStatusEntry[]) => {
    if (cleanupTimer !== undefined) {
      clearTimeout(cleanupTimer)
      cleanupTimer = undefined
    }
    const now = Date.now()
    const nextExpiry = list
      .filter(item => item.phase !== 'running')
      .map(item => Math.max(0, item.updatedAt + TERMINAL_STATUS_RETENTION_MS - now))
      .sort((a, b) => a - b)[0]
    if (nextExpiry !== undefined) {
      cleanupTimer = setTimeout(() => {
        if (!mounted) return
        const next = pruneExecutionStatuses(entries, Date.now())
        const signature = statusSnapshotSignature(next)
        entries = next
        if (signature !== lastSignature) {
          lastSignature = signature
          onUpdate(entries)
        }
        scheduleCleanup(entries)
      }, nextExpiry + 50)
    }
  }

  const commit = (next: ExecutionStatusEntry[]) => {
    if (!mounted) return
    const pruned = pruneExecutionStatuses(next, Date.now())
    const signature = statusSnapshotSignature(pruned)
    entries = pruned
    scheduleCleanup(entries)
    if (signature === lastSignature) return
    lastSignature = signature
    onUpdate(entries)
  }

  const onMessage = (message: unknown) => {
    if (!message || typeof message !== 'object') return
    const payload = message as Partial<ExecutionStatusMessage>
    if (payload.channel !== EXECUTION_STATUS_CHANNEL) return
    if ('entry' in payload && payload.entry) {
      commit(applyEntryToList(entries, payload.entry, Date.now()))
    } else if ('removeId' in payload && typeof payload.removeId === 'string') {
      commit(entries.filter(item => item.operationId !== payload.removeId))
    }
  }

  const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if ((area !== 'session' && area !== 'local') || !(EXECUTION_STATUS_STORAGE_KEY in changes)) return
    const value = changes[EXECUTION_STATUS_STORAGE_KEY].newValue
    if (Array.isArray(value)) {
      commit(value as ExecutionStatusEntry[])
    }
  }

  globalThis.chrome?.runtime?.onMessage?.addListener?.(onMessage)
  globalThis.chrome?.storage?.onChanged?.addListener?.(onStorageChanged)
  void readExecutionStatuses().then(commit).catch(() => undefined)

  return () => {
    mounted = false
    if (cleanupTimer !== undefined) clearTimeout(cleanupTimer)
    globalThis.chrome?.runtime?.onMessage?.removeListener?.(onMessage)
    globalThis.chrome?.storage?.onChanged?.removeListener?.(onStorageChanged)
  }
}
