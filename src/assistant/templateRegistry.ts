import type { PostingCity } from './postingCities'
import { postingCityKey } from './postingCities'
import { postingTitleName, sanitizePostingTitle } from './postingTitle'

export const TEMPLATE_SAVES_STORAGE_KEY = 'model-schedule-template-saves'
export const LEGACY_HIDDEN_RESULTS_STORAGE_KEY = 'model-schedule-hidden-template-results'
export const TEMPLATE_WORK_LOCK = 'prepare-scheduled-templates'

export type TemplatePlatform = 'skipthegames'
export type TemplateTypeNumber = 1 | 2

export type TemplateIdentityInput = {
  platform?: TemplatePlatform
  date: string
  modelId?: string | number
  modelName: string
  scheduledCity: string
  number: TemplateTypeNumber
}

export type StoredTemplateSave = {
  key: string
  platform?: TemplatePlatform
  modelId?: string
  scheduledCity?: string
  model: string
  city: string
  number: TemplateTypeNumber
  cities?: (PostingCity & { added: boolean; unavailable?: boolean })[]
  openingPattern?: string
  savedId?: number
  photoBadge?: string
  photoFingerprints?: string[]
  title: string
  previousIds: number[]
  confirmationTabId?: number
  baselineBeforeProofread?: true
}

export type StoredTemplateSaves = {
  date: string
  entries: StoredTemplateSave[]
}

export type AccountTemplateRecord = {
  id: number
  title: string
  edit?: string
  createdOn?: string
}

const KNOWN_TITLE_STYLES = [
  'Your Secret Desire',
  'Irresistibly Sexy',
  'Sultry & Sensual',
  'Sensual Beauty',
  'Seductive Diva',
  'Steamy Fantasy',
  'Naughty Queen',
  'Hot & Naughty',
  'All American',
  'Bedroom Eyes',
  'Desire Queen',
  'Smoking Hot',
  'Super Sexy',
  'Wild & Hot',
  'Gorgeous',
  'Lovely',
  'Sexy',
]

const inProcessLocks = new Map<string, Promise<unknown>>()

export async function withSerializedLock<T>(lockName: string, task: () => Promise<T>): Promise<T> {
  if (globalThis.navigator?.locks) {
    return navigator.locks.request(lockName, task)
  }
  const previous = inProcessLocks.get(lockName) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  const tail = previous.then(() => gate, () => gate)
  inProcessLocks.set(lockName, tail)
  await previous.catch(() => undefined)
  try {
    return await task()
  } finally {
    release()
    if (inProcessLocks.get(lockName) === tail) {
      inProcessLocks.delete(lockName)
    }
  }
}

export function normalizeIdentityText(value: string): string {
  return value.normalize('NFKC').replace(/[\p{Cf}\uFE0E\uFE0F]/gu, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

export function normalizeModelIdentityName(name: string): string {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

export function normalizeCityIdentity(city: string): string {
  return postingCityKey(city).replace(/\s+/g, ' ').trim()
}

function normalizedModelId(modelId: string | number | undefined): string | undefined {
  if (modelId === undefined) return undefined
  const value = normalizeIdentityText(String(modelId))
  return value || undefined
}

export function templateIdentityKey(input: TemplateIdentityInput): string {
  const platform = input.platform ?? 'skipthegames'
  const date = input.date.trim()
  const modelKey = normalizedModelId(input.modelId) ?? normalizeModelIdentityName(input.modelName)
  const cityKey = normalizeCityIdentity(input.scheduledCity)
  return JSON.stringify([platform, date, modelKey, cityKey, input.number])
}

export function templatePairLockName(
  input: Omit<TemplateIdentityInput, 'number'>,
  prefix = TEMPLATE_WORK_LOCK,
): string {
  const platform = input.platform ?? 'skipthegames'
  const date = input.date.trim()
  const modelKey = normalizedModelId(input.modelId) ?? normalizeModelIdentityName(input.modelName)
  const cityKey = normalizeCityIdentity(input.scheduledCity)
  return `${prefix}:${platform}:${date}:${modelKey}:${cityKey}`
}

export function parseLegacySaveKey(key: string): {
  date?: string
  modelId?: string
  scheduledCity?: string
  number?: TemplateTypeNumber
} {
  try {
    const parsed: unknown = JSON.parse(key)
    if (!Array.isArray(parsed) || parsed.length !== 4) return {}
    const [date, modelId, scheduledCity, number] = parsed
    return {
      date: typeof date === 'string' ? date.trim() : undefined,
      modelId: typeof modelId === 'string' || typeof modelId === 'number' ? String(modelId) : undefined,
      scheduledCity: typeof scheduledCity === 'string' ? scheduledCity : undefined,
      number: number === 1 || number === 2 ? number : undefined,
    }
  } catch {
    return {}
  }
}

export function matchesTemplateSave(
  save: StoredTemplateSave,
  storeDate: string,
  target: TemplateIdentityInput,
): boolean {
  const parsedKey = parseLegacySaveKey(save.key)
  const savePlatform = save.platform ?? 'skipthegames'
  const targetPlatform = target.platform ?? 'skipthegames'
  if (savePlatform !== targetPlatform) return false

  const saveDate = (parsedKey.date ?? storeDate).trim()
  if (saveDate !== target.date.trim()) return false

  const saveNumber = save.number ?? parsedKey.number
  if (saveNumber !== target.number) return false

  const saveScheduledCity = save.scheduledCity ?? parsedKey.scheduledCity ?? (saveNumber === 1 ? save.city : undefined)
  if (!saveScheduledCity || normalizeCityIdentity(saveScheduledCity) !== normalizeCityIdentity(target.scheduledCity)) {
    return false
  }

  const saveModelId = normalizedModelId(save.modelId ?? parsedKey.modelId)
  const targetModelId = normalizedModelId(target.modelId)
  if (saveModelId && targetModelId) {
    return saveModelId === targetModelId
  }
  return normalizeModelIdentityName(save.model) === normalizeModelIdentityName(target.modelName)
}

export function findExistingSavedTemplate(
  entries: readonly StoredTemplateSave[],
  storeDate: string,
  target: TemplateIdentityInput,
): StoredTemplateSave | undefined {
  const exactKey = JSON.stringify([target.date, target.modelId, target.scheduledCity, target.number])
  const exact = storeDate.trim() === target.date.trim()
    ? entries.find(entry => entry.key === exactKey)
    : undefined
  if (exact) return exact
  return entries.find(entry => matchesTemplateSave(entry, storeDate, target))
}

export function extractTitleModelAndCity(title: string): { model?: string; city?: string } {
  const stripped = title
    .normalize('NFKC')
    .replace(/[\p{Cf}\uFE0E\uFE0F]/gu, '')
    .replace(/^[\p{Extended_Pictographic}\s!.,-]+/gu, '')
    .replace(/[\p{Extended_Pictographic}\s!.,-]+$/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!stripped) return {}

  const match = /^(.+)\s+(?:visiting(?:\s+in)?|in)\s+(.+?)(?:\s+today)?$/i.exec(stripped)
  const rawCity = match?.[2]?.trim()
  const rawPrefix = match?.[1]?.trim()

  const fromPattern = postingTitleName(title)
  let model = fromPattern?.trim()
  if (!model && rawPrefix) {
    const lowerPrefix = rawPrefix.toLowerCase()
    const matchedStyle = KNOWN_TITLE_STYLES.find(style => lowerPrefix.startsWith(style.toLowerCase() + ' '))
    model = matchedStyle ? rawPrefix.slice(matchedStyle.length).trim() : rawPrefix
  }

  return {
    model: model || undefined,
    city: rawCity || undefined,
  }
}

function modelNamesMatch(extractedModel: string, targetModelName: string): boolean {
  const extracted = normalizeModelIdentityName(extractedModel)
  const full = normalizeModelIdentityName(targetModelName)
  const shortName = normalizeModelIdentityName(targetModelName.split(/\s+from\s+/i)[0] ?? targetModelName)
  if (!extracted || !full) return false
  if (extracted === full || extracted === shortName) return true
  const [givenName] = full.split(' ')
  return Boolean(givenName && !full.includes(' from ') && extracted === givenName)
}

export function findMatchingAccountTemplate<T extends AccountTemplateRecord>(
  templates: readonly T[],
  target: { date: string; modelName: string; city: string },
  claimedIds?: ReadonlySet<number>,
): T | undefined {
  const expectedCity = normalizeCityIdentity(target.city)
  if (!expectedCity) return undefined

  const matches = templates.filter(item => {
    if (claimedIds?.has(item.id)) return false
    if (item.createdOn?.trim() !== target.date.trim()) return false
    const { model, city } = extractTitleModelAndCity(item.title)
    if (!model || !city) return false
    if (normalizeCityIdentity(city) !== expectedCity) return false
    return modelNamesMatch(model, target.modelName)
  })

  if (!matches.length) return undefined
  return [...matches].sort((left, right) => left.id - right.id)[0]
}

export async function readTemplateSaves(storageKey = TEMPLATE_SAVES_STORAGE_KEY): Promise<StoredTemplateSaves | undefined> {
  if (!globalThis.chrome?.storage?.local) return undefined
  const data = await chrome.storage.local.get(storageKey)
  const saved = data[storageKey] as StoredTemplateSaves | undefined
  if (!saved || typeof saved !== 'object' || typeof saved.date !== 'string' || !Array.isArray(saved.entries)) {
    return undefined
  }
  return saved
}

export async function updateTemplateSaves(
  date: string,
  updater: (entries: StoredTemplateSave[]) => StoredTemplateSave[],
  storageKey = TEMPLATE_SAVES_STORAGE_KEY,
): Promise<StoredTemplateSaves> {
  return withSerializedLock(storageKey, async () => {
    const current = await readTemplateSaves(storageKey)
    const base = current?.date === date ? current.entries : []
    const next: StoredTemplateSaves = { date, entries: updater(base) }
    if (globalThis.chrome?.storage?.local) {
      await chrome.storage.local.set({ [storageKey]: next })
    }
    return next
  })
}

export async function writeTemplateSave(
  date: string,
  key: string,
  save?: StoredTemplateSave,
  storageKey = TEMPLATE_SAVES_STORAGE_KEY,
): Promise<StoredTemplateSaves> {
  return updateTemplateSaves(date, entries => {
    const filtered = entries.filter(entry => entry.key !== key)
    if (save) filtered.push(save)
    return filtered
  }, storageKey)
}

export type EnsureTemplateResult = {
  reused: boolean
  save: StoredTemplateSave
}

export async function ensureTemplateWithDedup(
  target: TemplateIdentityInput,
  options: {
    storageKey?: string
    accountMatchCity?: string
    loadAccountTemplates?: () => Promise<readonly AccountTemplateRecord[]>
    createTemplate: () => Promise<Omit<StoredTemplateSave, 'key' | 'model' | 'number'> & {
      key?: string
      model?: string
      number?: TemplateTypeNumber
    }>
  },
): Promise<EnsureTemplateResult> {
  const storageKey = options.storageKey ?? TEMPLATE_SAVES_STORAGE_KEY
  const lockName = templatePairLockName(target)
  return withSerializedLock(lockName, async () => {
    const stored = await readTemplateSaves(storageKey)
    const entries = stored?.date === target.date ? stored.entries : []
    const existingSaved = findExistingSavedTemplate(entries, stored?.date ?? target.date, target)
    if (existingSaved) {
      const cleanTitle = sanitizePostingTitle(existingSaved.title)
      return {
        reused: true,
        save: cleanTitle === existingSaved.title ? existingSaved : { ...existingSaved, title: cleanTitle },
      }
    }

    if (options.loadAccountTemplates) {
      const accountTemplates = await options.loadAccountTemplates()
      const claimedIds = new Set(entries.flatMap(entry => entry.savedId === undefined ? [] : [entry.savedId]))
      const matchCity = options.accountMatchCity ?? target.scheduledCity
      const matched = findMatchingAccountTemplate(
        accountTemplates,
        { date: target.date, modelName: target.modelName, city: matchCity },
        claimedIds,
      )
      if (matched) {
        const key = JSON.stringify([target.date, target.modelId ?? target.modelName, target.scheduledCity, target.number])
        const reusedSave: StoredTemplateSave = {
          key,
          platform: target.platform ?? 'skipthegames',
          modelId: target.modelId !== undefined ? String(target.modelId) : undefined,
          scheduledCity: target.scheduledCity,
          model: target.modelName,
          city: matchCity,
          number: target.number,
          savedId: matched.id,
          title: sanitizePostingTitle(matched.title),
          previousIds: [],
        }
        await writeTemplateSave(target.date, key, reusedSave, storageKey)
        return { reused: true, save: reusedSave }
      }
    }

    const created = await options.createTemplate()
    const key = created.key ?? JSON.stringify([target.date, target.modelId ?? target.modelName, target.scheduledCity, target.number])
    const savedRecord: StoredTemplateSave = {
      ...created,
      title: sanitizePostingTitle(created.title),
      key,
      platform: target.platform ?? 'skipthegames',
      modelId: target.modelId !== undefined ? String(target.modelId) : undefined,
      scheduledCity: target.scheduledCity,
      model: created.model ?? target.modelName,
      number: created.number ?? target.number,
    }
    await writeTemplateSave(target.date, key, savedRecord, storageKey)
    return { reused: false, save: savedRecord }
  })
}
