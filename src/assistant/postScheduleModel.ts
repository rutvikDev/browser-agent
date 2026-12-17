export const SKIPTHEGAMES_ORIGIN = 'https://skipthegames.com'
export const ALL_TEMPLATES_URL = `${SKIPTHEGAMES_ORIGIN}/account/all_templates`
export const POST_SCHEDULE_STORAGE_KEY = 'post-scheduling-state'
export const MAX_SCHEDULE_SLOTS = 15
export const DEFAULT_SCHEDULE_TABS = 4
export const DEFAULT_SCHEDULE_START_HOUR = 8
export const DEFAULT_SCHEDULE_END_HOUR = 20
export const DEFAULT_SCHEDULE_INTERVAL_MINUTES = 15

export type ScheduledRecord = {
  scheduledAt: string
  date?: string
  tabs: number
  slots: number
  published: number
}

export type PostScheduleState = {
  entries: TemplateScheduleEntry[]
  scannedAt?: string
  scanTabId?: number
  scheduleTabId?: number
  scheduledRecords?: Record<string, ScheduledRecord>
}

export type TemplateScheduleEntry = {
  id?: number
  rowIndex: number
  title: string
  category: string
  lastPosted: string
  neverPosted: boolean
  createdOn: string
  scheduleUrl?: string
  hasScheduleControl: boolean
  editUrl?: string
}

export function localDateYmd(date: Date = new Date()): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function buildPostingTimeSlots(
  startHour = DEFAULT_SCHEDULE_START_HOUR,
  endHour = DEFAULT_SCHEDULE_END_HOUR,
  intervalMinutes = DEFAULT_SCHEDULE_INTERVAL_MINUTES,
): string[] {
  const start = startHour * 60
  const end = endHour * 60
  const slots: string[] = []
  for (let minutes = start; minutes <= end; minutes += intervalMinutes) {
    slots.push(`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`)
  }
  return slots
}

export function buildPostingTimeBatches(
  tabCount = DEFAULT_SCHEDULE_TABS,
  slotsPerTab = MAX_SCHEDULE_SLOTS,
  startHour = DEFAULT_SCHEDULE_START_HOUR,
  endHour = DEFAULT_SCHEDULE_END_HOUR,
  intervalMinutes = DEFAULT_SCHEDULE_INTERVAL_MINUTES,
): string[][] {
  const allSlots = buildPostingTimeSlots(startHour, endHour, intervalMinutes)
  return Array.from({ length: tabCount }, (_, index) =>
    allSlots.slice(index * slotsPerTab, (index + 1) * slotsPerTab),
  )
}

export function parseTimeLabelToMinutes(raw: string): number | undefined {
  const normalized = raw.replace(/\s+/g, ' ').trim().toLowerCase()
  const match = /^(\d{1,2})\s*:\s*(\d{2})(?::\d{2})?\s*(a\.?m\.?|p\.?m\.?)?$/.exec(normalized)
  if (!match) return undefined
  let hour = Number(match[1])
  const minute = Number(match[2])
  const meridiem = match[3]?.replace(/\./g, '')
  if (minute < 0 || minute > 59) return undefined
  if (meridiem === 'am') {
    if (hour === 12) hour = 0
    else if (hour < 1 || hour > 12) return undefined
  } else if (meridiem === 'pm') {
    if (hour === 12) hour = 12
    else if (hour >= 1 && hour <= 11) hour += 12
    else return undefined
  } else if (hour < 0 || hour > 23) {
    return undefined
  }
  return hour * 60 + minute
}

export function normalizeScheduleActionText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/\p{Pd}/gu, ' ')
    .replace(/['‘’ʼ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function isPublishPostLabel(text: string): boolean {
  const normalized = normalizeScheduleActionText(text)
  return normalized === 'the post is good lets publish it' ||
    normalized === 'this post is good lets publish it'
}

export function templateRunKey(entry: Pick<TemplateScheduleEntry, 'id' | 'title' | 'createdOn'>): string {
  if (entry.id !== undefined) return `id:${entry.id}`
  return `title:${entry.title.trim().toLowerCase()}|${entry.createdOn.trim()}`
}

export function isTemplateFullyScheduled(record?: ScheduledRecord): boolean {
  return Boolean(record && record.published > 0 && record.published === record.tabs)
}

export function scheduleRecordMatchesDate(record: ScheduledRecord, date: string, timezone?: string) {
  if (record.date) return record.date === date
  const scheduledAt = new Date(record.scheduledAt)
  return Number.isFinite(scheduledAt.getTime()) && new Intl.DateTimeFormat('sv-SE', {
    dateStyle: 'short', timeZone: timezone,
  }).format(scheduledAt) === date
}

export function findScheduleEntryForSavedTemplate(
  entries: TemplateScheduleEntry[],
  target: { savedId?: number; title: string; date?: string },
): TemplateScheduleEntry | undefined {
  if (target.savedId !== undefined) {
    const byId = entries.find(entry => entry.id === target.savedId)
    if (byId) return byId
  }
  const wantedTitle = normalizeScheduleActionText(target.title)
  if (!wantedTitle) return undefined
  const matches = entries.filter(entry => normalizeScheduleActionText(entry.title) === wantedTitle)
  if (!matches.length) return undefined
  return [...matches].sort((left, right) => {
    const leftScore = (left.neverPosted ? 4 : 0) + (target.date && left.createdOn === target.date ? 2 : 0)
    const rightScore = (right.neverPosted ? 4 : 0) + (target.date && right.createdOn === target.date ? 2 : 0)
    if (leftScore !== rightScore) return rightScore - leftScore
    return (right.id ?? 0) - (left.id ?? 0)
  })[0]
}

export function isNeverPostedText(value: string): boolean {
  return /\bnever\s+posted\b/i.test(value.replace(/\s+/g, ' ').trim())
}

export function isAllTemplatesUrl(actual: string, expected = ALL_TEMPLATES_URL): boolean {
  try {
    const actualUrl = new URL(actual)
    const expectedUrl = new URL(expected)
    return actualUrl.origin === expectedUrl.origin &&
      actualUrl.pathname.replace(/\/$/, '') === expectedUrl.pathname.replace(/\/$/, '')
  } catch {
    return false
  }
}

export function filterTemplateEntries(
  entries: TemplateScheduleEntry[],
  {
    neverPostedOnly = true,
    createdDate = '',
    query = '',
  }: { neverPostedOnly?: boolean; createdDate?: string; query?: string } = {},
): TemplateScheduleEntry[] {
  const targetDate = createdDate.trim()
  const needle = query.trim().toLowerCase()
  return entries.filter(entry => {
    if (neverPostedOnly && !entry.neverPosted) return false
    if (targetDate && entry.createdOn !== targetDate) return false
    if (!needle) return true
    return [entry.title, entry.category, entry.lastPosted, entry.createdOn]
      .some(field => field.toLowerCase().includes(needle))
  })
}
