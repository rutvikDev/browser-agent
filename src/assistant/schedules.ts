import type { Job } from './router'

export const schedulePrefix = 'schedule:'
export type Schedule = {
  id: string; when: number; jobs: Job[]; status: 'pending' | 'running' | 'finished' | 'needs review'
  results?: string[]
}

export async function readSchedules() {
  const records = await chrome.storage.local.get(null)
  return Object.entries(records).filter(([key]) => key.startsWith(schedulePrefix))
    .map(([, value]) => value as Schedule).sort((a, b) => a.when - b.when)
}

export function requestedTimes(text: string) {
  const times = [...text.matchAll(/\b(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?!\d|:\d|\s*(?:am|pm|utc|gmt|ist)\b|[Z+-])/gi)]
  if (times.length) return times.map(([, day, time]) => day + 'T' + time)
  const relative = /\b(today|tomorrow)\s+(?:at\s+)?(\d{1,2})(?::([0-5]\d))?\s*(am|pm)\b(?!\s*(?:utc|gmt|ist)\b)/i.exec(text)
  if (!relative || Number(relative[2]) < 1 || Number(relative[2]) > 12) return []
  const date = new Date()
  if (relative[1].toLowerCase() === 'tomorrow') date.setDate(date.getDate() + 1)
  const hour = Number(relative[2]) % 12 + (relative[4].toLowerCase() === 'pm' ? 12 : 0)
  const pad = (value: number) => String(value).padStart(2, '0')
  return [date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + 'T' + pad(hour) + ':' + (relative[3] ?? '00')]
}
