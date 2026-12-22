import { SignInRequired } from '../navigation'
import { fetchModelSchedule, modelScheduleResultKey, type ModelScheduleFeed, type ModelScheduleResult, type ModelScheduleSettings } from './modelSchedule'
import { scheduledPrimaryCity, splitLocation } from './postingCityCatalog'
import { findTemplate, loadAccountTemplates, readSavedTemplateCities, type ExistingTemplate } from './skipTheGames'

export function calendarTemplateKey(modelId: string | number, location: string) {
  return JSON.stringify([String(modelId), location.toLowerCase()])
}

export function findCalendarTemplates(templates: ExistingTemplate[], model: string, location: string) {
  const { city } = splitLocation(location)
  const aliases = scheduledPrimaryCity(city) !== city ? ['Fishkill', 'Fishkills'] : []
  return findTemplate(templates, model, city, aliases).matches
}

async function loadCalendarTemplates(feed: ModelScheduleFeed) {
  const templateIds: Record<string, number[]> = {}
  const templateCities: Record<number, string[] | null> = {}
  if (!feed.schedules.length) return { templateIds, templateCities }

  const templates = await loadAccountTemplates(false, { allowEmpty: true, allPages: true })
  const singleMatches = new Map<number, ExistingTemplate>()
  for (const { model, location } of feed.schedules) {
    const key = calendarTemplateKey(model.id, location)
    if (key in templateIds) continue
    const matches = findCalendarTemplates(templates, model.name, location)
    const ids = [...new Set(matches.map(template => template.id))].slice(0, 2)
    templateIds[key] = ids
    if (ids.length === 1) singleMatches.set(ids[0], matches[0])
  }
  const matches = [...singleMatches.values()]
  for (let index = 0; index < matches.length; index += 4) {
    await Promise.all(matches.slice(index, index + 4).map(async template => {
      templateCities[template.id] = await readSavedTemplateCities(template).catch(() => null)
    }))
  }
  return { templateIds, templateCities }
}

export async function lookupCalendarTemplates(feed: ModelScheduleFeed): Promise<Pick<ModelScheduleResult, 'templateIds' | 'templateCities' | 'templateLookupError'>> {
  try {
    return await loadCalendarTemplates(feed)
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
    templates.templateCities = previous?.templateCities
  }
  return { feed, checkedAt, ...templates }
}
