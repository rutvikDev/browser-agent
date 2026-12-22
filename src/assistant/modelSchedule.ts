type ModelScheduleRow = {
  model: { id: string | number; name: string }
  date: string
  location: string
}

export type ModelScheduleFeed = {
  timezone: string
  from: string
  to: string
  schedules: ModelScheduleRow[]
}

export const modelScheduleSettingsKey = 'model-schedule-settings'
export const modelScheduleResultKey = 'model-schedule-result'
export const modelScheduleAlarm = 'model-schedule-daily'
export const defaultModelScheduleZone = 'America/New_York'
export const defaultModelScheduleUrl = 'https://bellefemme.fun/api/v1/model-schedules'

export type ModelScheduleSettings = { url: string; timezone: string; token?: string; refreshTime?: string; refreshDisabled?: boolean }
export type ModelScheduleResult = {
  feed?: ModelScheduleFeed
  templateIds?: Record<string, number[]>
  templateCities?: Record<number, string[] | null>
  templateLookupError?: 'sign-in' | 'unavailable'
  error?: string
  checkedAt: number
}

export async function fetchModelSchedule(settings: ModelScheduleSettings) {
  const url = new URL(settings.url)
  const endpoint = new URL(defaultModelScheduleUrl)
  let localToken: string | undefined
  if (url.origin === endpoint.origin && url.pathname.replace(/\/$/, '') === endpoint.pathname) {
    const local = await fetch(chrome.runtime.getURL('local-schedule-token.txt')).catch(() => undefined)
    if (local?.ok) localToken = (await local.text()).trim() || undefined
  }
  const savedToken = settings.token?.trim()
  const token = localToken ?? savedToken
  const request = (bearer?: string) => fetch(url, {
    credentials: 'omit',
    headers: bearer ? { Authorization: 'Bearer ' + bearer } : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  })
  let response = await request(token)
  if (response.status === 401 && savedToken && savedToken !== token) response = await request(savedToken)
  if (response.status === 401) {
    throw new Error(token ? 'The schedule API rejected the bearer token.' : 'The schedule API token is missing from this extension build.')
  }
  if (!response.ok) throw new Error('Schedule API returned HTTP ' + response.status + '.')
  return parseModelScheduleFeed(await response.json())
}

export function modelScheduleDate(timezone: string, date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: timezone }).format(date)
}

export function nextModelScheduleRun(timezone: string, after = Date.now()) {
  const day = modelScheduleDate(timezone, new Date(after))
  const format = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
  const first = Date.parse(day + 'T00:00:00Z') - 14 * 60 * 60 * 1000
  const step = 15 * 60 * 1000
  for (let time = Math.max(first, Math.floor(after / step) * step + step); time <= after + 26 * 60 * 60 * 1000; time += step) {
    if (format.format(time) === '06:00') return time
  }
  throw new Error('Could not find the next 6 AM in the selected time zone.')
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export function parseModelScheduleFeed(value: unknown): ModelScheduleFeed {
  const { timezone, from, to, schedules } = record(value)
  if (typeof timezone !== 'string' || !timezone || !isDate(from) || !isDate(to) || from > to || !Array.isArray(schedules)) {
    throw new Error('Expected a schedule response with a time zone, date range, and schedules array.')
  }
  new Intl.DateTimeFormat(undefined, { timeZone: timezone })
  const rows = schedules.map((entry, index) => {
    const { model, date, location } = record(entry)
    const { id, name } = record(model)
    const validId = typeof id === 'number' ? Number.isSafeInteger(id) : typeof id === 'string' && !!id.trim()
    if (!validId || (typeof id !== 'number' && typeof id !== 'string') || typeof name !== 'string' || !name.trim() ||
      !isDate(date) || date < from || date > to || typeof location !== 'string' || !location.trim()) {
      throw new Error(`Schedule row ${index + 1} needs a model ID, name, date within the feed range, and location.`)
    }
    return { model: { id, name: name.trim() }, date, location: location.trim() }
  })
  return { timezone, from, to, schedules: rows }
}

export function modelsForDate(feed: ModelScheduleFeed, date: string) {
  const models = new Map<string, { id: string; name: string; locations: string[] }>()
  for (const row of feed.schedules) {
    if (row.date !== date) continue
    const id = String(row.model.id)
    const model = models.get(id) ?? { id, name: row.model.name, locations: [] }
    if (!model.locations.some(location => location.toLowerCase() === row.location.toLowerCase())) model.locations.push(row.location)
    models.set(id, model)
  }
  return [...models.values()]
}

export const modelScheduleTimes = Array.from({ length: 49 }, (_, index) => {
  const minutes = 8 * 60 + index * 15
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
})
