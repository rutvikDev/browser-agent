import { errorMessage } from '../data'
import {
  fetchModelSchedule, modelScheduleAlarm, modelScheduleDate, modelScheduleResultKey, modelScheduleSettingsKey, nextModelScheduleRun,
  type ModelScheduleResult, type ModelScheduleSettings,
} from './modelSchedule'

async function readSettings() {
  return (await chrome.storage.local.get(modelScheduleSettingsKey))[modelScheduleSettingsKey] as ModelScheduleSettings | undefined
}

async function restoreModelScheduleAlarm(reset = false) {
  await navigator.locks.request(modelScheduleAlarm, async () => {
    const settings = await readSettings()
    if (!settings) {
      await chrome.alarms.clear(modelScheduleAlarm)
    } else if (reset || !await chrome.alarms.get(modelScheduleAlarm)) {
      await chrome.alarms.create(modelScheduleAlarm, { when: nextModelScheduleRun(settings.timezone) })
    }
  })
}

async function refreshModelSchedule(onAlarm: boolean) {
  await navigator.locks.request(modelScheduleAlarm, async () => {
    const settings = await readSettings()
    if (!settings) return
    const checkedAt = Date.now()
    const values = await chrome.storage.local.get(modelScheduleResultKey)
    const previous = values[modelScheduleResultKey] as ModelScheduleResult | undefined
    if (onAlarm) {
      if (await chrome.alarms.get(modelScheduleAlarm)) return
      await chrome.alarms.create(modelScheduleAlarm, { when: nextModelScheduleRun(settings.timezone, checkedAt) })
    } else if (previous?.feed && !previous.error &&
      modelScheduleDate(settings.timezone, new Date(previous.checkedAt)) === modelScheduleDate(settings.timezone, new Date(checkedAt))) return
    let result: ModelScheduleResult
    try {
      result = { checkedAt, feed: await fetchModelSchedule(settings) }
    } catch (error) {
      result = { checkedAt, feed: previous?.feed, error: errorMessage(error) }
    }
    const current = await readSettings()
    if (current?.url === settings.url && current.timezone === settings.timezone && current.token === settings.token) {
      await chrome.storage.local.set({ [modelScheduleResultKey]: result })
    }
  })
}

export function registerModelScheduleAlarm() {
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === modelScheduleAlarm) void refreshModelSchedule(true).catch(console.error)
  })
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.channel !== 'model-schedule' || sender.url !== chrome.runtime.getURL('index.html') &&
      sender.url !== chrome.runtime.getURL('index.html#assistant')) return
    refreshModelSchedule(false).then(() => respond({ ok: true }), error => respond({ ok: false, error: errorMessage(error) }))
    return true
  })
  chrome.runtime.onStartup.addListener(() => void restoreModelScheduleAlarm().catch(console.error))
  chrome.runtime.onInstalled.addListener(() => void restoreModelScheduleAlarm().catch(console.error))
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && modelScheduleSettingsKey in changes) void restoreModelScheduleAlarm(true).catch(console.error)
  })
}
