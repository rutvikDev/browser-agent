import { errorMessage } from '../data'
import { fetchCalendarWithTemplates, lookupCalendarTemplates } from './calendarTemplates'
import { nextUtopiaDraft } from './utopiaSchedule'
import {
  defaultModelScheduleUrl, defaultModelScheduleZone, modelScheduleAlarm, modelScheduleDate, modelScheduleResultKey, modelScheduleSettingsKey, nextModelScheduleRun,
  type ModelScheduleResult, type ModelScheduleSettings,
} from './modelSchedule'

async function readSettings() {
  return (await chrome.storage.local.get(modelScheduleSettingsKey))[modelScheduleSettingsKey] as ModelScheduleSettings | undefined
}

function nextRefresh(settings: ModelScheduleSettings) {
  return settings.refreshTime ? nextUtopiaDraft(settings.refreshTime) : nextModelScheduleRun(settings.timezone)
}

async function restoreModelScheduleAlarm(reset = false) {
  await navigator.locks.request(modelScheduleAlarm, async () => {
    const settings = await readSettings()
    if (!settings || settings.refreshDisabled) {
      await chrome.alarms.clear(modelScheduleAlarm)
    } else if (reset || !await chrome.alarms.get(modelScheduleAlarm)) {
      await chrome.alarms.create(modelScheduleAlarm, { when: nextRefresh(settings) })
    }
  })
}

async function refreshModelSchedule(onAlarm: boolean) {
  await navigator.locks.request(modelScheduleAlarm, async () => {
    const saved = await readSettings()
    if (onAlarm && !saved) return
    const settings = saved ?? { url: defaultModelScheduleUrl, timezone: defaultModelScheduleZone }
    const checkedAt = Date.now()
    const values = await chrome.storage.local.get(modelScheduleResultKey)
    const previous = values[modelScheduleResultKey] as ModelScheduleResult | undefined
    if (onAlarm) {
      if (settings.refreshDisabled) return
      await chrome.alarms.create(modelScheduleAlarm, { when: nextRefresh(settings) })
    }
    let result: ModelScheduleResult
    if (!onAlarm && previous?.feed && !previous.error &&
      modelScheduleDate(settings.timezone, new Date(previous.checkedAt)) === modelScheduleDate(settings.timezone, new Date(checkedAt))) {
      const cities = previous.templateCities
      if (previous.templateLookupError || (cities && Object.values(previous.templateIds ?? {}).every(ids =>
        ids.length !== 1 || ids[0] in cities))) return
      const templates = await lookupCalendarTemplates(previous.feed)
      result = { ...previous, ...templates }
    } else {
      try {
        result = await fetchCalendarWithTemplates(settings)
      } catch (error) {
        result = { ...previous, checkedAt, error: errorMessage(error) }
      }
    }
    const current = await readSettings()
    if ((!current && !saved) || (current?.url === settings.url && current.timezone === settings.timezone && current.token === settings.token)) {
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
