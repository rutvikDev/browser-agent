import { utopiaModelPhotoStore, type ModelPhotoFolder, type UtopiaModelPhoto } from '../media'
import { modelScheduleDate, type ModelScheduleFeed } from './modelSchedule'
import { loadModelPhotos } from './templatePhotos'

export type UtopiaPhotoModel = { key: string; name: string }
export type UtopiaPhotoChoice = { photo?: UtopiaModelPhoto; manual: boolean }
export type UtopiaPhotoChoices = Map<string, UtopiaPhotoChoice>

export function utopiaFirstName(name: string) {
  return name.split(/\s+/, 1)[0]
}

export function utopiaWeek(feed: ModelScheduleFeed, now = new Date()) {
  const monday = new Date(modelScheduleDate(feed.timezone, now) + 'T00:00:00Z')
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7)
  const dates = Array.from({ length: 7 }, (_, offset) => {
    const date = new Date(monday)
    date.setUTCDate(date.getUTCDate() + offset)
    return date.toISOString().slice(0, 10)
  })
  const schedules = feed.schedules.filter(row => dates.includes(row.date))
  return { dates, feed: { ...feed, schedules } }
}

export function utopiaPhotoModels(feed: ModelScheduleFeed) {
  const models = new Map<string, UtopiaPhotoModel>()
  for (const { model } of feed.schedules) {
    const name = utopiaFirstName(model.name).toLowerCase()
    const key = JSON.stringify([String(model.id), model.name.toLowerCase()])
    if (!models.has(name)) models.set(name, { key, name: model.name })
  }
  return [...models.values()]
}

export async function loadUtopiaPhotoChoices(models: readonly UtopiaPhotoModel[], folder: ModelPhotoFolder | undefined,
  preview: UtopiaPhotoChoices = new Map()): Promise<UtopiaPhotoChoices> {
  const saved = await Promise.all(models.map(model => utopiaModelPhotoStore.read(model.key)))
  const choices: UtopiaPhotoChoices = new Map()
  for (const [index, model] of models.entries()) {
    const photo = saved[index]
    const previous = preview.get(model.key)
    if (photo) choices.set(model.key, { photo, manual: true })
    else if (previous?.photo && !previous.manual) choices.set(model.key, previous)
  }

  const missing = models.filter(model => !choices.has(model.key))
  if (!folder || !missing.length) return choices
  const { createFrontPoseCheck } = await import('./frontPose')
  const check = await createFrontPoseCheck()
  try {
    for (const model of missing) {
      const { photos: [photo] } = await loadModelPhotos(model.name, folder, { limit: 1, acceptFrontView: check.accepts })
      choices.set(model.key, { photo, manual: false })
    }
  } finally {
    check.close()
  }
  return choices
}
