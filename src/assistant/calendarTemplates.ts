import { SignInRequired } from '../navigation'
import { fetchModelSchedule, modelScheduleResultKey, type ModelScheduleFeed, type ModelScheduleResult, type ModelScheduleSettings } from './modelSchedule'
import { scheduledPrimaryCity, splitLocation } from './postingCityCatalog'
import { findTemplate, loadAccountTemplates, type ExistingTemplate } from './skipTheGames'

export function calendarTemplateKey(modelId: string | number, location: string) {
  return JSON.stringify([String(modelId), location.toLowerCase()])
}

export function findCalendarTemplates(templates: ExistingTemplate[], model: string, location: string) {
  const { city } = splitLocation(location)
  const aliases = scheduledPrimaryCity(city) !== city ? ['Fishkill', 'Fishkills'] : []
  return findTemplate(templates, model, city, aliases).matches
}

async function loadCalendarTemplateIds(feed: ModelScheduleFeed) {
  const ids: Record<string, number[]> = {}
  if (!feed.schedules.length) return ids

  const templates = await loadAccountTemplates(false, { allowEmpty: true, allPages: true })

  for (const { model, location } of feed.schedules) {
    const key = calendarTemplateKey(model.id, location)
    if (key in ids) continue
    const matches = findCalendarTemplates(templates, model.name, location)
    ids[key] = [...new Set(matches.map(template => template.id))].slice(0, 2)
  }
  return ids
}

export async function lookupCalendarTemplates(feed: ModelScheduleFeed): Promise<Pick<ModelScheduleResult, 'templateIds' | 'templateLookupError'>> {
  try {
    return { templateIds: await loadCalendarTemplateIds(feed) }
  } catch (error) {
    return { templateLookupError: error instanceof SignInRequired ? 'sign-in' : 'unavailable' }
  }
}

export async function fetchCalendarWithTemplates(settings: ModelScheduleSettings) {
  const feed = await fetchModelSchedule(settings)
  const checkedAt = Date.now()
  const templates = await lookupCalendarTemplates(feed)
  if (templates.templateLookupError) {
    const storage = await chrome.storage.local.get(modelScheduleResultKey)
    const previous = storage[modelScheduleResultKey] as ModelScheduleResult | undefined
    templates.templateIds = previous?.templateIds
  }
  return { feed, checkedAt, ...templates }
}
