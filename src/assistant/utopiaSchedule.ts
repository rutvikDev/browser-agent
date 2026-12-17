export type UtopiaSchedule = { time: string; months: number; nextRunAt?: number }
export type UtopiaRunStatus = { at: number; message: string; error?: boolean }

export const utopiaScheduleKey = 'utopia-daily-draft'
export const utopiaRunKey = 'utopia-draft-run'
export const utopiaRunStatusKey = 'utopia-draft-run-status'

export async function recordUtopiaRun(message: string, error = false) {
  await chrome.storage.local.set({ [utopiaRunStatusKey]: { at: Date.now(), message, error } satisfies UtopiaRunStatus })
}

export function nextUtopiaDraft(time: string, now = new Date(), allowCurrentMinute = false) {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Choose a valid daily time.')
  const [hours, minutes] = time.split(':').map(Number)
  const next = new Date(now)
  next.setHours(hours, minutes, 0, 0)
  if (next <= now) {
    if (allowCurrentMinute && now.getTime() - next.getTime() < 60_000) return now.getTime()
    next.setDate(next.getDate() + 1)
    next.setHours(hours, minutes, 0, 0)
  }
  return next.getTime()
}

export async function readUtopiaSchedule() {
  return (await chrome.storage.local.get(utopiaScheduleKey))[utopiaScheduleKey] as UtopiaSchedule | undefined
}

export async function saveUtopiaSchedule(schedule?: UtopiaSchedule) {
  return navigator.locks.request(utopiaScheduleKey, async () => {
    if (schedule) {
      const nextRunAt = nextUtopiaDraft(schedule.time, new Date(), true)
      await chrome.alarms.create(utopiaScheduleKey, { when: nextRunAt })
      const saved = { ...schedule, nextRunAt }
      await chrome.storage.local.set({ [utopiaScheduleKey]: saved })
      return saved
    } else {
      await chrome.storage.local.remove(utopiaScheduleKey)
      await chrome.storage.session.remove(utopiaRunKey)
      await chrome.alarms.clear(utopiaScheduleKey)
    }
  })
}

async function reconcileUtopiaSchedule(firedAt?: number, runHere = false) {
  return navigator.locks.request(utopiaScheduleKey, async () => {
    const schedule = await readUtopiaSchedule()
    if (!schedule) return
    if (runHere) {
      const pending = (await chrome.storage.session.get(utopiaRunKey))[utopiaRunKey] as { months: number } | undefined
      if (pending) {
        await chrome.storage.session.remove(utopiaRunKey)
        return pending.months
      }
    }
    const alarm = await chrome.alarms.get(utopiaScheduleKey)
    const nextRunAt = schedule.nextRunAt ?? firedAt ?? alarm?.scheduledTime ?? nextUtopiaDraft(schedule.time)
    if (nextRunAt > Date.now()) {
      if (!alarm || Math.abs(alarm.scheduledTime - nextRunAt) > 60_000) await chrome.alarms.create(utopiaScheduleKey, { when: nextRunAt })
      if (!schedule.nextRunAt) await chrome.storage.local.set({ [utopiaScheduleKey]: { ...schedule, nextRunAt } })
      return
    }
    const next = nextUtopiaDraft(schedule.time)
    await chrome.alarms.create(utopiaScheduleKey, { when: next })
    await chrome.storage.local.set({ [utopiaScheduleKey]: { ...schedule, nextRunAt: next } })
    await recordUtopiaRun('Starting scheduled draft…')
    if (runHere) return schedule.months
    const id = crypto.randomUUID()
    try {
      await chrome.storage.session.set({ [utopiaRunKey]: { id, months: schedule.months } })
      await chrome.tabs.create({ url: chrome.runtime.getURL(`index.html?utopiaRun=${id}#utopia-guide`), active: false })
    } catch (error) {
      await chrome.storage.session.remove(utopiaRunKey)
      await recordUtopiaRun(`Could not open the scheduled draft tab. ${error instanceof Error ? error.message : String(error)}`, true)
    }
  })
}

export function takeDueUtopiaRun() {
  return reconcileUtopiaSchedule(undefined, true)
}

export function registerUtopiaSchedule() {
  const restore = () => void reconcileUtopiaSchedule().catch(console.error)
  chrome.runtime.onInstalled.addListener(restore)
  chrome.runtime.onStartup.addListener(restore)
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === utopiaScheduleKey) void reconcileUtopiaSchedule(alarm.scheduledTime).catch(console.error)
  })
}

export async function claimUtopiaRun(id: string) {
  return navigator.locks.request(utopiaScheduleKey, async () => {
    const run = (await chrome.storage.session.get(utopiaRunKey))[utopiaRunKey] as { id: string; months: number } | undefined
    if (run?.id !== id) return undefined
    await chrome.storage.session.remove(utopiaRunKey)
    return run.months
  })
}
