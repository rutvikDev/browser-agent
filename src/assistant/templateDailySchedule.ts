import { errorMessage } from '../data'
import { nextUtopiaDraft } from './utopiaSchedule'

export const templateDailyKey = 'templates-daily-workflow'
export const templateDailyStatusKey = 'templates-daily-status'
const pendingKey = 'templates-daily-pending'

export type TemplateDailySchedule = { time: string; nextRunAt: number }
export type TemplateDailyStatus = { at: number; message: string }

export function recordTemplateDailyStatus(message: string) {
  return chrome.storage.local.set({ [templateDailyStatusKey]: { at: Date.now(), message } satisfies TemplateDailyStatus })
}

export async function saveTemplateDailySchedule(time?: string) {
  return navigator.locks.request(templateDailyKey, async () => {
    await chrome.storage.session.remove(pendingKey)
    if (!time) {
      await chrome.storage.local.remove(templateDailyKey)
      await chrome.alarms.clear(templateDailyKey)
      return
    }
    const nextRunAt = nextUtopiaDraft(time, new Date(), true)
    await chrome.alarms.create(templateDailyKey, { when: nextRunAt })
    await chrome.storage.local.set({ [templateDailyKey]: { time, nextRunAt } satisfies TemplateDailySchedule })
  })
}

export async function takeTemplateDailyRun(runHere = true) {
  return navigator.locks.request(templateDailyKey, async () => {
    const values = await chrome.storage.local.get(templateDailyKey)
    const schedule = values[templateDailyKey] as TemplateDailySchedule | undefined
    if (!schedule) return false
    if (runHere && (await chrome.storage.session.get(pendingKey))[pendingKey]) {
      await chrome.storage.session.remove(pendingKey)
      return true
    }
    if (schedule.nextRunAt > Date.now()) {
      if (!await chrome.alarms.get(templateDailyKey)) await chrome.alarms.create(templateDailyKey, { when: schedule.nextRunAt })
      return false
    }
    const nextRunAt = nextUtopiaDraft(schedule.time)
    await chrome.alarms.create(templateDailyKey, { when: nextRunAt })
    await chrome.storage.local.set({ [templateDailyKey]: { ...schedule, nextRunAt } })
    await recordTemplateDailyStatus('Starting the daily template workflow…')
    if (runHere) return true
    try {
      await chrome.storage.session.set({ [pendingKey]: true })
      await chrome.tabs.create({ url: chrome.runtime.getURL('index.html'), active: false })
    } catch (error) {
      await chrome.storage.session.remove(pendingKey)
      await recordTemplateDailyStatus(errorMessage(error))
    }
    return false
  })
}

export function registerTemplateDailySchedule() {
  const check = () => void takeTemplateDailyRun(false).catch(console.error)
  chrome.runtime.onInstalled.addListener(check)
  chrome.runtime.onStartup.addListener(check)
  chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === templateDailyKey) check() })
}
