import { useEffect, useState, type FormEvent } from 'react'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Clock3, Database, MapPin } from 'lucide-react'
import { errorMessage, hostPermission } from '../data'
import type { Job } from './router'
import { command } from './session'
import { readSchedules, requestedTimes, schedulePrefix, type Schedule } from './schedules'
import {
  createTemplateProofread, formatPhotoAttachmentStatus, loadAccountTemplates, prepareModelTemplate, readModelTemplateSource, removeDraftLocations,
  savedTemplateId, savedTemplateOnTab, savedTemplateUrl, saveModelTemplate, TemplateActionRejected, templateIdsForTitle, templatePageStage,
} from './skipTheGames'
import { attachTemplatePhotos } from './templatePhotos'
import { formatDriveEstimate, postingCityKey, resolvePostingCities, type PostingCity, type PostingCityOptions } from './postingCities'
import {
  defaultModelScheduleUrl, defaultModelScheduleZone, fetchModelSchedule, modelScheduleDate, modelScheduleResultKey, modelScheduleSettingsKey,
  modelsForDate, modelScheduleTimes, parseModelScheduleFeed,
  type ModelScheduleFeed, type ModelScheduleResult, type ModelScheduleSettings,
} from './modelSchedule'

type TemplateRun = { key: string; model: string; city: string; number: 1 | 2; message: string; photoBadge?: string; tabId?: number; error?: boolean; openingPattern?: string; savedId?: number; pendingSave?: boolean;
  cities?: (PostingCity & { added: boolean; unavailable?: boolean })[];
  copy?: { sourceTitle: string; sourceBody: string; title: string; body: string } }

const templateSavesKey = 'model-schedule-template-saves'
const legacyHiddenResultsKey = 'model-schedule-hidden-template-results'
const templateWorkLock = 'prepare-scheduled-templates'
const parallelModels = 2
type TemplateSave = Pick<TemplateRun, 'key' | 'model' | 'city' | 'number' | 'cities' | 'openingPattern' | 'savedId'> & {
  title: string; previousIds: number[]; confirmationTabId?: number
}
type TemplateSaves = { date: string; entries: TemplateSave[] }
type HiddenTemplateResults = { date: string; keys: string[] }

function templateSaveResult(save: TemplateSave, run?: TemplateRun): TemplateRun {
  if (save.savedId === undefined) return { ...run, ...save, error: false, pendingSave: true,
    message: 'Awaiting save confirmation from Skipthegames.' }
  const message = run?.savedId !== undefined ? run.message :
    'Save confirmed by Skipthegames.' + (run && !run.error && !run.pendingSave ? ' ' + run.message : '')
  return { ...run, ...save, error: false, pendingSave: false, message }
}

async function confirmTemplateSave(save: TemplateSave, attempts: number) {
  let listed: Awaited<ReturnType<typeof loadAccountTemplates>> | undefined
  for (let attempt = 0; attempt < attempts; attempt++) {
    const direct = await savedTemplateOnTab(save.confirmationTabId, save.title, save.previousIds)
    if (direct !== undefined) return { id: direct, listed }
    listed = await loadAccountTemplates(true).catch(() => listed)
    const id = listed && savedTemplateId(listed, save.title, save.previousIds)
    if (id !== undefined) return { id, listed }
    if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 950 * (attempt + 1)))
  }
  return { id: await savedTemplateOnTab(save.confirmationTabId, save.title, save.previousIds), listed }
}

export function ModelSchedulePreview() {
  const [feed, setFeed] = useState<ModelScheduleFeed>()
  const [selectedDate, setSelectedDate] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [url, setUrl] = useState(defaultModelScheduleUrl)
  const [token, setToken] = useState('')
  const [timezone, setTimezone] = useState(defaultModelScheduleZone)
  const [settings, setSettings] = useState<ModelScheduleSettings>()
  const [result, setResult] = useState<ModelScheduleResult>()
  const [ready, setReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const [settingsError, setSettingsError] = useState('')
  const [preparingTemplate, setPreparingTemplate] = useState(false)
  const [templateError, setTemplateError] = useState('')
  const [templateRuns, setTemplateRuns] = useState<TemplateRun[]>([])
  const [checkingSave, setCheckingSave] = useState<string>()
  const [removingResult, setRemovingResult] = useState<string>()
  const [modelPhotos, setModelPhotos] = useState<File[]>([])
  const today = modelScheduleDate(feed?.timezone ?? settings?.timezone ?? defaultModelScheduleZone)
  const date = selectedDate || today
  const models = feed ? modelsForDate(feed, date) : []
  const displayDate = new Intl.DateTimeFormat(undefined, {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(date + 'T00:00:00Z'))
  const timeZone = feed?.timezone ?? settings?.timezone ?? defaultModelScheduleZone
  const templateJobs = date === today ? models.flatMap(model => model.locations.map(city => ({
    model, city, firstKey: JSON.stringify([date, model.id, city, 1]), secondKey: JSON.stringify([date, model.id, city, 2]),
  }))) : []

  async function prepareTemplates() {
    if (!templateJobs.length || preparingTemplate || checkingSave || removingResult) return
    setPreparingTemplate(true)
    setTemplateError('')
    const order = new Map(templateJobs.flatMap(job => [job.firstKey, job.secondKey]).map((key, index) => [key, index]))
    const update = (entry: TemplateRun) => setTemplateRuns(previous => {
      const index = previous.findIndex(item => item.key === entry.key)
      return index < 0 ? [...previous, entry].sort((left, right) => (order.get(left.key) ?? 0) - (order.get(right.key) ?? 0)) :
        previous.map(item => item.key === entry.key ? entry : item)
    })
    try {
      if (!await chrome.permissions.request({ origins: ['https://skipthegames.com/*', 'https://*.skipthegames.com/*'] })) {
        throw new Error('Chrome needs access to Skipthegames to prepare templates.')
      }
      await navigator.locks.request(templateWorkLock, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error('Templates are already being prepared in another tab.')
        const keys = new Set(order.keys())
        const storage = await chrome.storage.local.get([templateSavesKey, legacyHiddenResultsKey])
        const stored = storage[templateSavesKey] as TemplateSaves | undefined
        const legacy = storage[legacyHiddenResultsKey] as HiddenTemplateResults | undefined
        const hidden = new Set(legacy?.date === date ? legacy.keys : [])
        const saves = new Map((stored?.date === date ? stored.entries : []).map(save => [save.key, save]))
        const fresh = await loadAccountTemplates(true).catch(() => undefined)
        const templates = fresh ?? await loadAccountTemplates()
        const listed = new Map(templates.map(item => [item.id, item]))
        async function writeSave(key: string, save?: TemplateSave) {
          await navigator.locks.request(templateSavesKey, async () => {
            const entries = [...saves.values()].filter(entry => entry.key !== key)
            if (save) entries.push(save)
            await chrome.storage.local.set({ [templateSavesKey]: { date, entries } satisfies TemplateSaves })
            if (save) saves.set(key, save)
            else saves.delete(key)
          })
        }
        const kept = new Map<string, TemplateRun>()
        const editable = new Set<string>()
        for (const save of [...saves.values()]) {
          if (!keys.has(save.key) && !hidden.has(save.key)) continue
          const run = templateRuns.find(run => run.key === save.key)
          const id = save.savedId ?? savedTemplateId(templates, save.title, save.previousIds) ??
            await savedTemplateOnTab(save.confirmationTabId ?? run?.tabId, save.title, save.previousIds)
          if (hidden.has(save.key) && fresh && (id === undefined || !listed.has(id))) {
            await writeSave(save.key)
            continue
          }
          if (id !== undefined && save.savedId === undefined) await writeSave(save.key, { ...save, savedId: id })
          if (keys.has(save.key)) kept.set(save.key, templateSaveResult({ ...save, savedId: id }, run))
        }
        for (const run of templateRuns) {
          if (!keys.has(run.key) || hidden.has(run.key) || kept.has(run.key) || run.tabId === undefined) continue
          const tab = await chrome.tabs.get(run.tabId).catch(() => undefined)
          const stage = templatePageStage(tab?.url)
          if (stage) kept.set(run.key, run)
          if (stage === 'draft') editable.add(run.key)
        }
        if (legacy && (fresh || legacy.date !== date)) await chrome.storage.local.remove(legacyHiddenResultsKey)
        setTemplateRuns([...kept.values()])
        const savedIds = new Set([...saves.values()].flatMap(save => save.savedId === undefined ? [] : [save.savedId]))
        const cityPlans = new Map<string, ReturnType<typeof resolvePostingCities>>()
        const earlierOpenings = new Map([...kept.values()].flatMap(run => run.openingPattern ? [[run.key, run.openingPattern] as const] : []))
        const usedNearby = new Map<string, Set<string>>()
        for (const job of templateJobs) {
          const keptNearby = kept.get(job.secondKey)
          if (!keptNearby) continue
          const used = usedNearby.get(job.model.id) ?? new Set<string>()
          used.add(postingCityKey(keptNearby.city))
          usedNearby.set(job.model.id, used)
        }
        function planCities(city: string, options: PostingCityOptions) {
          const key = JSON.stringify([city, options])
          const saved = cityPlans.get(key)
          if (saved) return saved
          const plan = resolvePostingCities(city, timeZone, options).then(result => {
            if (!result.cities.length) cityPlans.delete(key)
            return result
          }).catch(reason => {
            cityPlans.delete(key)
            throw reason
          })
          cityPlans.set(key, plan)
          return plan
        }
        async function preparePair(job: typeof templateJobs[number]) {
          let source: Awaited<ReturnType<typeof readModelTemplateSource>> | undefined
          const pairEarlierOpenings = () => [...earlierOpenings].flatMap(([key, opening]) =>
            key === job.firstKey || key === job.secondKey ? [] : [opening])
          async function prepare(entry: Pick<TemplateRun, 'key' | 'model' | 'city' | 'number'>, options: PostingCityOptions,
            initialPlan?: Awaited<ReturnType<typeof resolvePostingCities>>, onPrepared?: (run: TemplateRun) => Promise<void>) {
            update({ ...entry, message: 'Checking the posting locations and reviewing copy with Ollama…' })
            try {
              source ??= await readModelTemplateSource(templates, job.model, job.city, modelPhotos, savedIds)
              const plan = initialPlan ?? await planCities(entry.city, options)
              const result = await prepareModelTemplate(source, { date, timezone: timeZone, titleIndex: order.get(entry.key) ?? 0 },
                plan, options, { read: pairEarlierOpenings, reserve: pattern => earlierOpenings.set(entry.key, pattern) })
              const run = { ...entry, ...result }
              await onPrepared?.(run)
              kept.set(run.key, run)
              editable.add(run.key)
              update(run)
              return run
            } catch (reason) {
              earlierOpenings.delete(entry.key)
              update({ ...entry, error: true, message: errorMessage(reason) })
            }
          }
          const entry = { model: job.model.name, city: job.city }
          if (modelPhotos.length) {
            for (const key of [job.firstKey, job.secondKey]) {
              const run = kept.get(key)
              if (run?.tabId === undefined || !editable.has(key)) continue
              update({ ...run, message: 'Checking reference photos and attaching blurred matches…' })
              try {
                source ??= await readModelTemplateSource(templates, job.model, job.city, modelPhotos, savedIds)
                const attached = await attachTemplatePhotos(run.tabId, source.photos)
                const photoBadge = formatPhotoAttachmentStatus(source, attached).trim()
                const updated = { ...run, photoBadge, message: photoBadge }
                kept.set(key, updated)
                update(updated)
              } catch (reason) {
                update({ ...run, message: 'Could not attach photos. ' + errorMessage(reason) })
              }
            }
          }
          if (kept.has(job.firstKey) && kept.has(job.secondKey)) return
          const firstPlan = await planCities(job.city, { limit: 5 }).catch(reason => ({ cities: [], note: errorMessage(reason) }))
          const reserved = firstPlan.cities.flatMap(place => place.drive &&
            !job.model.locations.some(city => postingCityKey(city) === postingCityKey(place.city)) ? [{ ...place, drive: place.drive }] : [])
            .sort((a, b) => a.drive.maxMinutes - b.drive.maxMinutes || a.drive.minMinutes - b.drive.minMinutes)[0]
          const firstExclude = kept.get(job.secondKey)?.cities?.filter(place => place.added).map(place => place.city) ??
            (reserved ? [reserved.city] : [])
          const firstExcludedKeys = new Set(firstExclude.map(postingCityKey))
          const primary = kept.get(job.firstKey) ?? await prepare({ ...entry, key: job.firstKey, number: 1 }, {
            limit: 5, exclude: firstExclude,
          }, { ...firstPlan, cities: firstPlan.cities.filter(place => !firstExcludedKeys.has(postingCityKey(place.city))) })
          if (kept.has(job.secondKey)) return
          const used = usedNearby.get(job.model.id) ?? new Set<string>()
          const scheduled = new Set(job.model.locations.map(postingCityKey))
          const occupied = new Set(primary?.cities?.filter(place => place.added).map(place => postingCityKey(place.city)))
          const nearby = primary && firstPlan.cities.flatMap(place => place.drive &&
            !occupied.has(postingCityKey(place.city)) && !scheduled.has(postingCityKey(place.city)) &&
            !used.has(postingCityKey(place.city)) ? [{ ...place, drive: place.drive }] : [])
            .sort((left, right) => left.drive.maxMinutes - right.drive.maxMinutes || left.drive.minMinutes - right.drive.minMinutes)[0]
          if (!nearby) {
            const confirmed = primary?.cities?.filter(place => place.added) ?? []
            const movable = confirmed.filter(place => postingCityKey(place.city) !== postingCityKey(primary?.city ?? job.city) &&
              !scheduled.has(postingCityKey(place.city)) && !used.has(postingCityKey(place.city)))
              .sort((a, b) => (a.drive?.maxMinutes ?? Infinity) - (b.drive?.maxMinutes ?? Infinity))
            if (primary?.tabId !== undefined && editable.has(job.firstKey) && confirmed.length === 5 && movable.length >= 2) {
              const moved = movable.slice(0, 2)
              const lead = moved[0]!
              const second = await prepare({ ...entry, key: job.secondKey, city: lead.city, number: 2 }, {
                limit: 2, exclude: confirmed.filter(place => !moved.includes(place)).map(place => place.city),
              }, { cities: moved.map(({ city, region, countryCode }) => ({ city, region, countryCode })) }, async run => {
                if (!moved.every(place => run.cities?.some(city => city.added && postingCityKey(city.city) === postingCityKey(place.city)))) {
                  if (run.tabId !== undefined) await chrome.tabs.remove(run.tabId).catch(() => undefined)
                  throw new Error('Template 2 could not confirm both cities. Template 1 still has its five locations.')
                }
                try {
                  await removeDraftLocations(primary.tabId!, moved.map(place => place.city))
                } catch (reason) {
                  editable.delete(job.firstKey)
                  kept.delete(job.firstKey)
                  update({ ...primary, tabId: undefined, error: true, message: 'Could not update the draft locations. ' + errorMessage(reason) })
                  throw reason
                }
                const updated = { ...primary, cities: confirmed.filter(place => !moved.includes(place)),
                  message: 'Kept three posting locations and moved two to Template 2.' }
                kept.set(job.firstKey, updated)
                update(updated)
              })
              if (second) {
                used.add(postingCityKey(second.city))
                usedNearby.set(job.model.id, used)
              }
              return
            }
            update({ ...entry, key: job.secondKey, number: 2, error: true, message: primary
              ? 'No different nearby city was confirmed for Template 2.' : 'Skipped because Template 1 failed. Retry template preparation.' })
            return
          }
          const result = await prepare({ ...entry, key: job.secondKey, city: nearby.city, number: 2 }, {
            limit: 3, exclude: [primary?.city ?? job.city, ...(primary?.cities?.filter(place => place.added).map(place => place.city) ?? [])],
            knownPrimary: { city: nearby.city, region: nearby.region, countryCode: nearby.countryCode },
          })
          if (result) {
            used.add(postingCityKey(result.city))
            usedNearby.set(job.model.id, used)
          }
        }
        async function finalize(run: TemplateRun) {
          const { key, tabId, model, city, number, cities, openingPattern, copy } = run
          if (tabId === undefined || !copy || saves.has(key)) return
          update({ ...run, error: false, message: 'Saving your template on Skipthegames…' })
          const save: TemplateSave = { key, model, city, number, cities, openingPattern, title: copy.title,
            previousIds: templateIdsForTitle([...listed.values()], copy.title), confirmationTabId: tabId }
          try {
            if (modelScheduleDate(timeZone) !== date) throw new Error('The scheduled day changed before the template could be saved.')
            try { await saveModelTemplate(tabId, copy.title, () => writeSave(key, save)) }
            catch (reason) {
              if (!saves.has(key)) throw reason
              if (reason instanceof TemplateActionRejected) {
                await writeSave(key)
                throw reason
              }
            }
            const confirmation = await confirmTemplateSave(save, 4)
            for (const item of confirmation.listed ?? []) listed.set(item.id, item)
            if (confirmation.id !== undefined) {
              const confirmed = { ...save, savedId: confirmation.id }
              await writeSave(key, confirmed)
              if (!listed.has(confirmation.id)) listed.set(confirmation.id, { id: confirmation.id, title: save.title })
              update(templateSaveResult(confirmed, run))
              return
            }
            update(templateSaveResult(save, run))
          } catch (reason) {
            update(saves.has(key) ? templateSaveResult(save, run) : { ...run, error: true, message: errorMessage(reason) })
          }
        }
        async function processPair(job: typeof templateJobs[number]) {
          await preparePair(job)
          const pair = [kept.get(job.firstKey), kept.get(job.secondKey)].filter(run => run !== undefined)
          const drafts = pair.filter(run => !saves.has(run.key))
          if (pair.length !== 2) {
            for (const run of drafts) {
              update({ ...run, error: false, message: 'Draft ready. Saving waits until both templates are ready to proofread.' })
            }
            return
          }
          const proofread: TemplateRun[] = []
          for (const run of drafts) {
            try {
              if (run.tabId === undefined || !run.copy) throw new Error('Could not find the prepared draft.')
              update({ ...run, error: false, message: 'Opening the proofread page on Skipthegames…' })
              await createTemplateProofread(run.tabId, run.copy.title)
              proofread.push(run)
            } catch (reason) {
              update({ ...run, error: true, message: errorMessage(reason) })
            }
          }
          if (proofread.length === drafts.length) {
            for (const run of proofread) await finalize(run)
          } else {
            for (const run of proofread) {
              update({ ...run, error: false, message: 'Proofread page ready. Saving waits until both templates pass the proofread check.' })
            }
          }
        }
        const byModel = new Map<string, typeof templateJobs>()
        for (const job of templateJobs) {
          const group = byModel.get(job.model.id)
          if (group) group.push(job)
          else byModel.set(job.model.id, [job])
        }
        const groups = [...byModel.values()]
        let next = 0
        const workers = Array.from({ length: Math.min(parallelModels, groups.length) }, async () => {
          for (let group = groups[next++]; group; group = groups[next++]) {
            for (const job of group) {
              try { await processPair(job) }
              catch (reason) { setTemplateError(`${job.model.name} in ${job.city}. ${errorMessage(reason)}`) }
            }
          }
        })
        await Promise.all(workers)
      })
    } catch (reason) {
      setTemplateError(errorMessage(reason))
    } finally {
      setPreparingTemplate(false)
    }
  }

  function openTemplate(run: TemplateRun) {
    const opened = run.savedId !== undefined ? chrome.tabs.create({ url: savedTemplateUrl(run.savedId) }) :
      run.tabId !== undefined ? chrome.tabs.update(run.tabId, { active: true }) : undefined
    void opened?.catch(() => setTemplateError('Could not open that template.'))
  }

  async function checkTemplateSave(run: TemplateRun) {
    if (preparingTemplate || checkingSave || removingResult) return
    setCheckingSave(run.key)
    setTemplateError('')
    try {
      await navigator.locks.request(templateWorkLock, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error('Template work is already running in another tab.')
        const stored = (await chrome.storage.local.get(templateSavesKey))[templateSavesKey] as TemplateSaves | undefined
        if (stored?.date !== date) return
        const save = stored.entries.find(entry => entry.key === run.key)
        if (!save) return
        const savedId = save.savedId ?? (await confirmTemplateSave({ ...save, confirmationTabId: save.confirmationTabId ?? run.tabId }, 2)).id
        const checked = { ...save, savedId }
        if (savedId !== undefined && save.savedId === undefined) {
          const entries = stored.entries.map(entry => entry.key === save.key ? checked : entry)
          await chrome.storage.local.set({ [templateSavesKey]: { date, entries } satisfies TemplateSaves })
        }
        const result = templateSaveResult(checked, run)
        setTemplateRuns(previous => previous.map(entry => entry.key === run.key ? result : entry))
      })
    } catch (reason) {
      setTemplateError(errorMessage(reason))
    } finally {
      setCheckingSave(undefined)
    }
  }

  async function removeTemplateResult(key: string) {
    if (preparingTemplate || checkingSave || removingResult) return
    setRemovingResult(key)
    setTemplateError('')
    try {
      await navigator.locks.request(templateWorkLock, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error('Template work is already running in another tab.')
        const storage = await chrome.storage.local.get([templateSavesKey, legacyHiddenResultsKey])
        const stored = storage[templateSavesKey] as TemplateSaves | undefined
        const hidden = storage[legacyHiddenResultsKey] as HiddenTemplateResults | undefined
        const changes: Record<string, TemplateSaves | HiddenTemplateResults> = {}
        if (stored?.date === date && stored.entries.some(save => save.key === key)) {
          changes[templateSavesKey] = { date, entries: stored.entries.filter(save => save.key !== key) }
        }
        if (hidden?.date === date && hidden.keys.includes(key)) {
          changes[legacyHiddenResultsKey] = { date, keys: hidden.keys.filter(hiddenKey => hiddenKey !== key) }
        }
        if (Object.keys(changes).length) await chrome.storage.local.set(changes)
        setTemplateRuns(previous => previous.filter(run => run.key !== key))
      })
    } catch (reason) {
      setTemplateError(errorMessage(reason))
    } finally {
      setRemovingResult(undefined)
    }
  }

  function moveDate(days: number) {
    const next = new Date(date + 'T00:00:00Z')
    next.setUTCDate(next.getUTCDate() + days)
    setSelectedDate(next.toISOString().slice(0, 10))
  }

  useEffect(() => {
    if (!globalThis.chrome?.storage) return
    let mounted = true
    const change = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !(modelScheduleResultKey in changes)) return
      const next = changes[modelScheduleResultKey].newValue as ModelScheduleResult | undefined
      setResult(next)
      if (next?.feed) setFeed(next.feed)
    }
    chrome.storage.onChanged.addListener(change)
    void chrome.storage.local.get([modelScheduleSettingsKey, modelScheduleResultKey, templateSavesKey, legacyHiddenResultsKey]).then(values => {
      if (!mounted) return
      const saved = values[modelScheduleSettingsKey] as ModelScheduleSettings | undefined
      const latest = values[modelScheduleResultKey] as ModelScheduleResult | undefined
      const saves = values[templateSavesKey] as TemplateSaves | undefined
      const legacy = values[legacyHiddenResultsKey] as HiddenTemplateResults | undefined
      setSettings(saved)
      if (saved) { setUrl(saved.url); setTimezone(saved.timezone) }
      setResult(latest)
      if (latest?.feed) setFeed(latest.feed)
      if (saves) setTemplateRuns(previous => previous.length ? previous : saves.entries.filter(save =>
        legacy?.date !== saves.date || !legacy.keys.includes(save.key)).map(save => templateSaveResult(save)))
      setReady(true)
      if (saved && (!latest?.feed || latest.error || modelScheduleDate(saved.timezone, new Date(latest.checkedAt)) !== modelScheduleDate(saved.timezone))) {
        setLoading(true)
        void chrome.runtime.sendMessage({ channel: 'model-schedule' }).then(response => {
          if (!response?.ok) throw new Error(response?.error || 'Could not refresh today’s schedule.')
        }).catch(reason => { if (mounted) setError(errorMessage(reason)) })
          .finally(() => { if (mounted) setLoading(false) })
      }
    }).catch(reason => { if (mounted) setSettingsError(errorMessage(reason)) })
    return () => { mounted = false; chrome.storage.onChanged.removeListener(change) }
  }, [])

  async function saveRefresh(event: FormEvent) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setSettingsError('')
    try {
      const endpoint = new URL(url.trim())
      const zone = timezone.trim()
      modelScheduleDate(zone)
      if (endpoint.username || endpoint.password || endpoint.hash) throw new Error('Enter the API URL without login credentials or a fragment.')
      if (!await chrome.permissions.request(hostPermission(endpoint.href))) throw new Error('Chrome needs access to the schedule API.')
      const nextToken = token || (settings?.url === endpoint.href ? settings.token : undefined)
      if (nextToken && endpoint.protocol !== 'https:') throw new Error('Bearer authentication requires an HTTPS API URL.')
      const next = { url: endpoint.href, timezone: zone, token: nextToken }
      const feed = await fetchModelSchedule(next)
      await chrome.storage.local.set({
        [modelScheduleSettingsKey]: next,
        [modelScheduleResultKey]: { feed, checkedAt: Date.now() } satisfies ModelScheduleResult,
      })
      setSettings(next)
      setToken('')
    } catch (reason) {
      setSettingsError(errorMessage(reason))
    } finally {
      setSaving(false)
    }
  }

  async function disableRefresh() {
    setSaving(true)
    setSettingsError('')
    try {
      await chrome.storage.local.remove(modelScheduleSettingsKey)
      setSettings(undefined)
      setToken('')
    } catch (reason) {
      setSettingsError(errorMessage(reason))
    } finally {
      setSaving(false)
    }
  }

  async function importToken(file: File) {
    setSettingsError('')
    try {
      const value = /^\s*(?:export\s+)?token\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s#]+))\s*(?:#[^\r\n]*)?$/im.exec(await file.text())
      const imported = value?.[1] ?? value?.[2] ?? value?.[3]
      if (!imported || !/^[A-Za-z0-9._~+\/|=-]+$/.test(imported)) throw new Error('The .env file needs a valid token value.')
      setToken(imported)
    } catch (reason) {
      setSettingsError(errorMessage(reason))
    }
  }

  async function importFeed(file: File) {
    setLoading(true)
    setError('')
    setFeed(undefined)
    try {
      const next = parseModelScheduleFeed(JSON.parse(await file.text()))
      setSelectedDate('')
      setFeed(next)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setLoading(false)
    }
  }

  return <>
    <header className="schedules-heading">
      <div>
        <h1>Schedules</h1>
        <p><time dateTime={date}>{displayDate}</time><span aria-hidden="true">·</span>{timeZone.replaceAll('_', ' ')}</p>
      </div>
      <div className="schedule-date-controls" role="group" aria-label="Schedule date">
        <button className="schedule-today" onClick={() => setSelectedDate('')} disabled={date === today}>Today</button>
        <div className="schedule-date-stepper">
          <button aria-label="Previous day" onClick={() => moveDate(-1)}><ChevronLeft size={18} /></button>
          <input aria-label="Schedule day" type="date" value={date} onChange={event => {
            const value = event.currentTarget.value
            if (!value || /^\d{4}-\d{2}-\d{2}$/.test(value)) setSelectedDate(value)
          }} />
          <button aria-label="Next day" onClick={() => moveDate(1)}><ChevronRight size={18} /></button>
        </div>
      </div>
    </header>
    {loading && <p className="schedule-feedback" role="status">Refreshing model schedules…</p>}
    {(error || result?.error) && <p className="notice error" role="alert">{error || result?.error}</p>}
    <div className="schedule-overview">
      <section className="panel schedule-models" aria-labelledby="schedule-models-title">
        <div className="panel-head">
          <h2 id="schedule-models-title">{date === today ? 'Today’s models' : 'Models for this date'}</h2>
          {feed && <span className="schedule-model-count">{models.length} {models.length === 1 ? 'model' : 'models'}</span>}
        </div>
        {models.length > 0 ? <div className="schedule-table">
          <table>
            <thead><tr><th scope="col">Model</th><th scope="col">Location</th>{date === today && <th scope="col">Progress</th>}</tr></thead>
            <tbody>{models.map(model => {
              const keys = templateJobs.filter(job => job.model.id === model.id).flatMap(job => [job.firstKey, job.secondKey])
              const shownRuns = templateRuns.filter(run => keys.includes(run.key))
              const saved = shownRuns.filter(run => run.savedId !== undefined).length
              const total = keys.length
              const status = saved === total ? `${saved}/${total} saved` :
                preparingTemplate && shownRuns.some(run => !run.error && !run.pendingSave && run.savedId === undefined) ? `In progress · ${saved}/${total} saved` :
                shownRuns.some(run => run.error) ? `${saved}/${total} saved · Needs review` :
                shownRuns.some(run => run.pendingSave) ? `${saved}/${total} saved · Awaiting confirmation` :
                preparingTemplate ? 'Queued' : shownRuns.length ? `${saved}/${total} saved` : 'Not started'
              return <tr key={model.id}>
              <th scope="row">{model.name}</th>
              <td><span><MapPin size={15} aria-hidden="true" />{model.locations.join(' / ')}</span></td>
              {date === today && <td>{status && <span role="status">{status}</span>}
                {shownRuns.filter(run => run.tabId !== undefined || run.savedId !== undefined || run.error || run.pendingSave).map(run => <div key={run.key} className="schedule-template-result">
                  <div className="schedule-template-result-actions">
                    {run.tabId !== undefined || run.savedId !== undefined ?
                      <button type="button" className="link-button" aria-label={`Open Template ${run.number} for ${model.name} in ${run.city}`} onClick={() => openTemplate(run)}>
                        Template {run.number} · {run.city}{run.savedId !== undefined ? ' · Saved' : ''}
                      </button> : <small>Template {run.number} · {run.city}</small>}
                    <button type="button" className="link-button" aria-label={`Remove Template ${run.number} for ${model.name} in ${run.city} from Schedules`}
                      title="Clear this result so the template can be created again" disabled={preparingTemplate || Boolean(checkingSave || removingResult)}
                      onClick={() => void removeTemplateResult(run.key)}>{removingResult === run.key ? 'Removing…' : 'Remove result'}</button>
                  </div>
                  {run.photoBadge && <div className="schedule-feedback"><small>{run.photoBadge}</small></div>}
                  {run.error && <div className="notice error"><small>Template {run.number}: {run.message}</small></div>}
                  {run.pendingSave && <div className="schedule-feedback">
                    <button type="button" className="link-button" disabled={preparingTemplate || Boolean(checkingSave || removingResult)}
                      aria-label={`Check save for Template ${run.number} for ${model.name} in ${run.city}`}
                      onClick={() => void checkTemplateSave(run)}>{checkingSave === run.key ? 'Checking…' : 'Check save'}</button>
                  </div>}
                </div>)}
              </td>}
            </tr>})}</tbody>
          </table>
        </div> : <div className="schedule-empty">
          <CalendarDays size={23} aria-hidden="true" />
          <p>{loading || !ready ? 'Loading model schedule…' : feed ? date < feed.from || date > feed.to
            ? `Feed dates run from ${feed.from} to ${feed.to}.` : 'No models scheduled for this date.'
            : settings ? 'No model schedule available for this date.' : 'Connect the API or import a file under Schedule source.'}</p>
        </div>}
        {templateJobs.length > 0 && <div className="schedule-template-action">
          <label>Model pics folder <input type="file" accept="image/*" multiple {...{ webkitdirectory: '' }}
            disabled={preparingTemplate} onChange={event => setModelPhotos(Array.from(event.currentTarget.files ?? []))} />
            {modelPhotos.length > 0 && <small className="schedule-feedback"> ({modelPhotos.length} files loaded)</small>}</label>
          <button className="button primary small" disabled={preparingTemplate || Boolean(checkingSave || removingResult)} onClick={() => void prepareTemplates()}>
            {preparingTemplate ? 'Preparing and saving templates…' : 'Prepare and save today’s templates'}
          </button>
          {templateError && <p className="notice error" role="alert">{templateError}</p>}
          {!preparingTemplate && templateRuns.length > 0 && <details><summary>View template results</summary><ul className="schedule-template-runs" aria-label="Template results">
            {templateRuns.map(run => <li key={run.key}>
              <strong>{run.model} · Template {run.number} · {run.city}</strong>
              <p className={run.error ? 'notice error' : 'schedule-feedback'}>{run.message}</p>
              {run.cities?.length ? <details className="schedule-city-estimates">
                <summary>City and drive estimates</summary>
                <table>
                  <thead><tr><th scope="col">City</th><th scope="col">State or region</th><th scope="col">Drive from {run.city}</th><th scope="col">Added</th></tr></thead>
                  <tbody>{run.cities.map(place => <tr key={place.city}>
                    <th scope="row">{place.city}</th><td>{place.region}</td>
                    <td>{place.drive ? formatDriveEstimate(place.drive) : postingCityKey(place.city) === postingCityKey(run.city) ? 'Primary city' : 'From Template 1'}</td><td>{place.added ? 'Yes' : place.unavailable ? 'Unavailable on site' : 'No'}</td>
                  </tr>)}</tbody>
                </table>
              </details> : null}
              {run.copy && <details className="schedule-copy-preview">
                <summary>Review title and body</summary>
                <div className="schedule-copy-columns">
                  <section aria-label="Reference post"><h4>Reference</h4><strong>{run.copy.sourceTitle}</strong><p>{run.copy.sourceBody}</p></section>
                  <section aria-label="Rewritten draft"><h4>Draft</h4><strong>{run.copy.title}</strong><p>{run.copy.body}</p></section>
                </div>
              </details>}
              {(run.tabId !== undefined || run.savedId !== undefined) &&
                <button className="link-button" aria-label={`Open Template ${run.number} for ${run.model} in ${run.city}`} onClick={() => openTemplate(run)}>
                  {run.savedId !== undefined ? 'Open saved template' : 'Open draft'}
                </button>}
            </li>)}
          </ul></details>}
        </div>}
      </section>
      <section className="panel schedule-window" aria-labelledby="schedule-window-title">
        <div className="schedule-window-content">
          <h2 id="schedule-window-title"><Clock3 size={18} aria-hidden="true" />Posting window</h2>
          <p className="schedule-hours">8:00 AM <span aria-hidden="true">–</span> 8:00 PM</p>
          <p className="schedule-cadence">{modelScheduleTimes.length} slots per model · Every 15 minutes</p>
        </div>
        <details className="schedule-slots">
          <summary>View posting times<ChevronDown size={16} aria-hidden="true" /></summary>
          <ol aria-label="Posting times">{modelScheduleTimes.map(time => <li key={time}><time dateTime={time}>{time}</time></li>)}</ol>
        </details>
      </section>
    </div>
    <details className="panel schedule-source">
    <summary><Database size={17} aria-hidden="true" />Schedule source<ChevronDown size={16} aria-hidden="true" /></summary>
    <div className="schedule-source-body">
    {ready && <form className="chat-create" onSubmit={saveRefresh}>
      <label>Schedule API URL <input required type="url" value={url} onChange={event => setUrl(event.currentTarget.value)} /></label>
      <label>Bearer token .env file <input type="file" onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void importToken(file)
      }} /></label>
      {(token || settings?.token) && <p>{token ? 'Token imported. Save to apply it.' : 'Bearer token saved in this Chrome profile.'}</p>}
      <label>Time zone <input required value={timezone} onChange={event => setTimezone(event.currentTarget.value)} /></label>
      <p>Refreshes the preview from a GET endpoint daily at 6 AM. Chrome must be open to refresh on time.</p>
      <div className="chat-tools">
        <button className="button primary small" disabled={saving}>{settings ? 'Update daily refresh' : 'Enable daily refresh'}</button>
        {settings && <button className="button secondary small" type="button" disabled={saving} onClick={() => void disableRefresh()}>Disable daily refresh</button>}
      </div>
      {settings && <p role="status">Daily refresh enabled at 6 AM ({settings.timezone}).</p>}
    </form>}
    {settingsError && <p role="alert" className="notice error">{settingsError}</p>}
    {result && <p>Last API refresh {new Date(result.checkedAt).toLocaleString()}{result.error ? ' failed.' : ' succeeded.'}</p>}
    <label>Schedule response JSON <input type="file" accept=".json,application/json" disabled={loading} onChange={event => {
      const file = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (file) void importFeed(file)
    }} /></label>
    </div>
    </details>
  </>
}

export function useSchedules(todayOnly = false) {
  const [schedules, setSchedules] = useState<Schedule[]>([])
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!globalThis.chrome?.storage) return
    let mounted = true
    const load = () => void readSchedules().then(items => { if (mounted) setSchedules(items) }).catch(console.error)
    const change = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && Object.keys(changes).some(key => key.startsWith(schedulePrefix))) load()
    }
    chrome.storage.onChanged.addListener(change)
    load()
    return () => { mounted = false; chrome.storage.onChanged.removeListener(change) }
  }, [])
  useEffect(() => {
    if (todayOnly) {
      const midnight = new Date()
      midnight.setHours(24, 0, 0, 0)
      const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, midnight.getTime() - Date.now()))
      return () => window.clearTimeout(timer)
    }
    const next = schedules.find(item => item.status === 'pending' && item.when > now)
    if (!next) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, Math.min(next.when - Date.now(), 2147483647)))
    return () => window.clearTimeout(timer)
  }, [schedules, now, todayOnly])
  if (todayOnly) {
    const today = new Date().toDateString()
    return schedules.filter(item => new Date(item.when).toDateString() === today)
  }
  return schedules.filter(item => item.status === 'running' || (item.status === 'pending' && item.when > Math.max(now, Date.now())))
}

export function ScheduleList({ onError, defaultToToday = false }: { onError: (message: string) => void; defaultToToday?: boolean }) {
  const [todayOnly, setTodayOnly] = useState(defaultToToday)
  const schedules = useSchedules(todayOnly)
  const title = todayOnly ? 'Today’s workflows' : 'Upcoming schedules'
  const statuses: Record<Schedule['status'], string> = { pending: 'Scheduled', running: 'Running', finished: 'Finished', 'needs review': 'Needs review' }
  return <section className={'panel schedule-list' + (defaultToToday ? ' schedule-workflows' : '')} aria-label={title}>
    <div className="panel-head"><h2>{title}</h2>{defaultToToday && <button className="button secondary small" onClick={() => setTodayOnly(!todayOnly)}>
      {todayOnly ? 'Show upcoming' : 'Show today'}
    </button>}</div>
    {schedules.length ? <ul>{schedules.map(item => <li className="schedule-entry" key={item.id}>
      <div className="schedule-entry-head">
        <time dateTime={new Date(item.when).toISOString()}>{new Date(item.when).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
        <span className={'badge' + (item.status === 'running' ? ' running' : '')}>{statuses[item.status]}</span>
      </div>
      <ul className="schedule-jobs">{item.jobs.map(job => <li key={job.profile.id + job.destination.url}><strong>{job.profile.name}</strong><span>{job.destination.name}</span></li>)}</ul>
      {item.status === 'pending' && <button className="button secondary small" onClick={() => void command({ action: 'cancel-schedule', id: item.id }).catch(e => onError(errorMessage(e)))}>Cancel schedule</button>}
    </li>)}</ul> : <div className={defaultToToday ? 'schedule-empty' : 'empty'}>
      {defaultToToday && <CalendarDays size={23} aria-hidden="true" />}
      <p>{todayOnly ? 'No workflows scheduled for today.' : 'No upcoming workflows scheduled.'}</p>
    </div>}
  </section>
}

export function ScheduleForm({ planId, jobs, prompt, done }: { planId: string; jobs: Job[]; prompt: string; done: () => void }) {
  const [times, setTimes] = useState(() => {
    const suggested = requestedTimes(prompt)
    return (suggested.length ? suggested : ['']).map(value => ({ id: crypto.randomUUID(), value }))
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setError('')
    const dates = times.map(({ value }) => new Date(value).getTime())
    if (dates.some(time => !Number.isFinite(time) || time <= Date.now()) || new Set(dates).size !== dates.length) {
      setError('Choose distinct dates and times in the future.')
      return
    }
    setBusy(true)
    try {
      const origins = [...new Set(jobs.map(job => hostPermission(job.destination.url).origins[0]))]
      if (!await chrome.permissions.request({ origins })) throw new Error('Chrome needs access to the selected websites.')
      await command({ action: 'schedule', id: planId, times: dates })
      done()
    } catch (e) { setError(errorMessage(e)) }
    finally { setBusy(false) }
  }
  return <form className="chat-plan chat-create" onSubmit={save}>
    <h3>Schedule workflow</h3>
    <p>Each time runs the profiles and websites above once. Times use {Intl.DateTimeFormat().resolvedOptions().timeZone}. Chrome must be open to run on time.</p>
    {times.map(({ id, value }, index) => <div key={id} className="chat-tools">
      <label>Run {index + 1}<input type="datetime-local" required value={value} onChange={event => {
        const next = event.target.value
        setTimes(items => items.map(item => item.id === id ? { id, value: next } : item))
      }} /></label>
      {times.length > 1 && <button type="button" className="button secondary small" onClick={() => setTimes(items => items.filter(item => item.id !== id))}>Remove</button>}
    </div>)}
    {error && <p role="alert" className="notice error">{error}</p>}
    <div className="chat-tools">
      <button type="button" className="button secondary small" onClick={() => setTimes(items => [...items, { id: crypto.randomUUID(), value: '' }])}>Add another time</button>
      <button className="button primary small" disabled={busy}>Save schedules</button>
    </div>
  </form>
}
