import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Calendar, CalendarDays, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clock3, Layers, MapPin } from 'lucide-react'
import { clearAllExtensionStorage, errorMessage, hostPermission, storageResetEpoch } from '../data'
import { modelPhotoFolderStore } from '../media'
import type { Job } from './router'
import { scheduleRecordMatchesDate } from './postScheduleModel'
import { command } from './session'
import { readSchedules, requestedTimes, schedulePrefix, type Schedule } from './schedules'
import {
  availablePostingCities, closeSavedTemplateTab, closeTemplateSourceTab, createTemplateProofread, findTemplate, formatPhotoAttachmentStatus, loadAccountTemplates, prepareModelTemplate, readModelTemplateSource,
  savedTemplateId, savedTemplateOnTab, savedTemplateUrl, saveModelTemplate, TemplateActionRejected, templateIdsForTitle, templatePageStage,
} from './skipTheGames'
import {
  POST_SCHEDULE_STORAGE_KEY, findScheduleEntryForSavedTemplate, isTemplateFullyScheduled, readPostScheduleState,
  scheduleSavedTemplate, templateRunKey,
  type PostScheduleState, type ScanTemplatesResult, type ScheduledRecord, type TemplateScheduleEntry,
} from './skipTheGamesSchedule'
import { photosForTemplate } from './photoLibrary'
import { attachTemplatePhotos, loadModelPhotos } from './templatePhotos'
import { ModelPhotoPicker } from './ModelPhotoPicker'
import { recordTemplateDailyStatus, saveTemplateDailySchedule, takeTemplateDailyRun, templateDailyKey, templateDailyStatusKey, type TemplateDailySchedule, type TemplateDailyStatus } from './templateDailySchedule'
import {
  comparePostingCities, formatDriveEstimate, isPreferredPostingCity, maxCitiesPerTemplate, postingCityKey, resolvePickerPostingCities,
  resolvePostingCities, splitPostingCities, targetNearbyPostingCities, type PostingCity,
} from './postingCities'
import {
  defaultModelScheduleUrl, defaultModelScheduleZone, fetchModelSchedule, modelScheduleDate, modelScheduleResultKey, modelScheduleSettingsKey,
  modelsForDate, modelScheduleTimes,
  type ModelScheduleFeed, type ModelScheduleResult, type ModelScheduleSettings,
} from './modelSchedule'

type TemplateRun = { key: string; model: string; city: string; number: 1 | 2; title?: string; message: string; photoBadge?: string; tabId?: number; error?: boolean; openingPattern?: string; savedId?: number; pendingSave?: boolean;
  reused?: boolean;
  scheduling?: boolean; scheduleError?: string;
  previousIds?: number[]; photoFingerprints?: string[];
  cities?: (PostingCity & { added: boolean; unavailable?: boolean })[];
  copy?: { sourceTitle: string; sourceBody: string; title: string; titleCity: string; body: string } }

const templateSavesKey = 'model-schedule-template-saves'
const legacyHiddenResultsKey = 'model-schedule-hidden-template-results'
const templateWorkLock = 'prepare-scheduled-templates'
const templateOrigins = ['https://skipthegames.com/*', 'https://*.skipthegames.com/*']
type TemplateSave = Pick<TemplateRun, 'key' | 'model' | 'city' | 'number' | 'cities' | 'openingPattern' | 'savedId' | 'photoBadge' | 'photoFingerprints' | 'reused'> & {
  title: string; previousIds: number[]; confirmationTabId?: number; baselineBeforeProofread?: true
}
type TemplateSaves = { date: string; entries: TemplateSave[] }
type HiddenTemplateResults = { date: string; keys: string[] }

function selectedPostingCities(run: TemplateRun | undefined) {
  return run?.cities?.filter(place => place.added).map(place => place.city) ?? (run ? [run.city] : [])
}

function postingCityCount(...groups: string[][]) {
  return new Set(groups.flat().map(postingCityKey)).size
}

function templateSaveResult(save: TemplateSave, run?: TemplateRun): TemplateRun {
  if (save.savedId === undefined) return { ...run, ...save, error: false, pendingSave: true,
    message: 'Awaiting save confirmation from Skipthegames.' }
  const message = save.reused ? 'Reused an existing template.' : run?.savedId !== undefined ? run.message :
    'Save confirmed by Skipthegames.' + (run && !run.error && !run.pendingSave ? ' ' + run.message : '')
  return { ...run, ...save, error: false, pendingSave: false, message }
}

function listedTemplateId(templates: Awaited<ReturnType<typeof loadAccountTemplates>>, save: TemplateSave, date: string) {
  return savedTemplateId(templates, save.title, save.previousIds, save.baselineBeforeProofread ? undefined : date)
}

async function confirmTemplateSave(save: TemplateSave, date: string, attempts: number) {
  let listed: Awaited<ReturnType<typeof loadAccountTemplates>> | undefined
  for (let attempt = 0; attempt < attempts; attempt++) {
    const direct = await savedTemplateOnTab(save.confirmationTabId, save.title, save.previousIds)
    if (direct !== undefined) return direct
    listed = await loadAccountTemplates(true).catch(() => listed)
    const id = listed && listedTemplateId(listed, save, date)
    if (id !== undefined) return id
    if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 950 * (attempt + 1)))
  }
  return savedTemplateOnTab(save.confirmationTabId, save.title, save.previousIds)
}

async function reconcileTemplateSaves(date: string) {
  return navigator.locks.request(templateWorkLock, { ifAvailable: true }, async lock => {
    if (!lock) return []
    const storage = await chrome.storage.local.get([templateSavesKey, legacyHiddenResultsKey])
    const stored = storage[templateSavesKey] as TemplateSaves | undefined
    const legacy = storage[legacyHiddenResultsKey] as HiddenTemplateResults | undefined
    if (stored?.date !== date) return []
    const pending = stored.entries.filter(save => save.savedId === undefined &&
      (legacy?.date !== date || !legacy.keys.includes(save.key)))
    if (!pending.length) return []
    const templates = await loadAccountTemplates(true).catch(() => loadAccountTemplates())
    const claimed = new Set(stored.entries.map(save => save.savedId))
    const confirmed = new Map<string, TemplateSave & { savedId: number }>()
    for (const save of pending) {
      const id = listedTemplateId(templates, save, date)
      if (id === undefined || claimed.has(id)) continue
      claimed.add(id)
      confirmed.set(save.key, { ...save, savedId: id })
    }
    if (confirmed.size) {
      const entries = stored.entries.map(save => confirmed.get(save.key) ?? save)
      await chrome.storage.local.set({ [templateSavesKey]: { date, entries } satisfies TemplateSaves })
      await Promise.all([...confirmed.values()].map(save => closeSavedTemplateTab(save.confirmationTabId, save.savedId)))
    }
    return [...confirmed.values()]
  })
}

function scheduleRecordForRun(
  run: TemplateRun | undefined,
  entries: TemplateScheduleEntry[],
  records: Record<string, ScheduledRecord>,
  date: string,
  timezone: string,
): ScheduledRecord | undefined {
  if (!run || run.savedId === undefined) return undefined
  const direct = records[`id:${run.savedId}`]
  if (direct) return scheduleRecordMatchesDate(direct, date, timezone) ? direct : undefined
  if (run.reused) return undefined
  const title = run.title ?? run.copy?.title ?? ''
  if (!title) return undefined
  const matched = findScheduleEntryForSavedTemplate(entries, { savedId: run.savedId, title, date })
  const record = matched ? records[templateRunKey(matched)] : records[`title:${title.trim().toLowerCase()}|${date}`]
  return record && scheduleRecordMatchesDate(record, date, timezone) ? record : undefined
}

function modelTemplateJobs(models: ReturnType<typeof modelsForDate>, date: string) {
  return models.flatMap(model => model.locations.map(city => ({
    model, city, firstKey: JSON.stringify([date, model.id, city, 1]), secondKey: JSON.stringify([date, model.id, city, 2]),
  })))
}

export function ModelSchedulePreview({ onNotify, active = true }: { onNotify?: (message: string, error?: boolean) => void; active?: boolean } = {}) {
  const [feed, setFeed] = useState<ModelScheduleFeed>()
  const [selectedDate, setSelectedDate] = useState('')
  const [error, setError] = useState('')
  const [visibleScheduleError, setVisibleScheduleError] = useState('')
  const [loading, setLoading] = useState(false)
  const [refreshTime, setRefreshTime] = useState('06:00')
  const [settings, setSettings] = useState<ModelScheduleSettings>()
  const [result, setResult] = useState<ModelScheduleResult>()
  const [ready, setReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const [settingsError, setSettingsError] = useState('')
  const [dailyTime, setDailyTime] = useState('')
  const [dailySchedule, setDailySchedule] = useState<TemplateDailySchedule>()
  const [dailyStatus, setDailyStatus] = useState<TemplateDailyStatus>()
  const [savingDaily, setSavingDaily] = useState(false)
  const [startingDaily, setStartingDaily] = useState(false)
  const [runningJobs, setRunningJobs] = useState<Record<string, true>>({})
  const [jobStages, setJobStages] = useState<Record<string, string>>({})
  const [progress, setProgress] = useState<Record<string, string>>({})
  const runningJobsRef = useRef(new Set<string>())
  const startingPrepareRef = useRef(false)
  const templatesLoadRef = useRef<Promise<{ fresh?: Awaited<ReturnType<typeof loadAccountTemplates>>; templates: Awaited<ReturnType<typeof loadAccountTemplates>> }> | undefined>(undefined)
  const preparingTemplate = Object.keys(runningJobs).length > 0
  const [savingPhotoFolder, setSavingPhotoFolder] = useState(false)
  const [templateError, setTemplateError] = useState('')
  const [templatePairErrors, setTemplatePairErrors] = useState<Record<string, string>>({})
  const [templateRuns, setTemplateRuns] = useState<TemplateRun[]>([])
  const [checkingSave, setCheckingSave] = useState<string>()
  const [removingResult, setRemovingResult] = useState<string>()
  const [clearingStorage, setClearingStorage] = useState(false)
  const [scheduledRecords, setScheduledRecords] = useState<Record<string, ScheduledRecord>>({})
  const [scannedEntries, setScannedEntries] = useState<TemplateScheduleEntry[]>([])
  const [schedulingKeys, setSchedulingKeys] = useState<Record<string, true>>({})
  const anyScheduling = Object.keys(schedulingKeys).length > 0
  const today = modelScheduleDate(feed?.timezone ?? settings?.timezone ?? defaultModelScheduleZone)
  const date = selectedDate || today
  const models = feed ? modelsForDate(feed, date) : []
  const displayDate = new Intl.DateTimeFormat('en-GB', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(date + 'T00:00:00Z'))
  const timeZone = feed?.timezone ?? settings?.timezone ?? defaultModelScheduleZone
  const templateJobs = date === today ? modelTemplateJobs(models, date) : []

  useEffect(() => {
    const message = error || result?.error || ''
    setVisibleScheduleError(message)
    if (!message) return
    const timer = window.setTimeout(() => setVisibleScheduleError(''), 5000)
    return () => window.clearTimeout(timer)
  }, [error, result])

  function reportProgress(keys: Iterable<string>, text: string) {
    setProgress(previous => {
      const next = { ...previous }
      for (const key of keys) next[key] = text
      return next
    })
  }

  function reportTemplateProgress(run: Pick<TemplateRun, 'key' | 'number'>, message: string) {
    const job = templateJobs.find(job => job.firstKey === run.key || job.secondKey === run.key)
    if (job) reportProgress([job.firstKey], `Template ${run.number} · ${message}`)
  }

  async function scheduleSavedRuns(
    runs: TemplateRun[],
    targetDate: string,
    upsertRun: (entry: TemplateRun) => void = entry =>
      setTemplateRuns(previous => previous.map(item => item.key === entry.key ? entry : item)),
    workflowZone = timeZone,
  ) {
    const initialState = await readPostScheduleState()
    setScheduledRecords(initialState.scheduledRecords ?? {})
    setScannedEntries(initialState.entries)
    await Promise.all(runs.map(async run => {
      const title = run.title ?? run.copy?.title ?? ''
      if (run.savedId === undefined || !title) return
      const existing = scheduleRecordForRun(run, initialState.entries, initialState.scheduledRecords ?? {}, targetDate, workflowZone)
      if (isTemplateFullyScheduled(existing)) return
      setSchedulingKeys(previous => ({ ...previous, [run.key]: true }))
      upsertRun({ ...run, scheduling: true, scheduleError: undefined, error: false, message: 'Scheduling 49 posts (8:00 AM–8:00 PM)…' })
      try {
        const scheduled = await scheduleSavedTemplate(
          { savedId: run.savedId, title, date: targetDate, timezone: workflowZone, requireSavedId: run.reused },
          { focusFirstTab: false, autoPublish: true, closePublishedTabs: true, onProgress: message => reportTemplateProgress(run, message) },
        )
        const latestState = scheduled.state
        setScheduledRecords(latestState.scheduledRecords ?? {})
        setScannedEntries(latestState.entries)
        const outcome = scheduled.outcome
        const publishIssues = outcome?.tabs.map(tab => tab.publishError).filter((item): item is string => Boolean(item)) ?? []
        const nextRecord = latestState.scheduledRecords?.[templateRunKey(scheduled.entry)]
        const fullyScheduled = scheduled.skippedAlreadyScheduled || isTemplateFullyScheduled(nextRecord)
        const issue = publishIssues[0] ?? (!fullyScheduled && outcome
          ? `Published ${outcome.totalPublished}/${outcome.tabs.length} schedule tabs.`
          : undefined)
        upsertRun({
          ...run,
          scheduling: false,
          scheduleError: issue,
          message: fullyScheduled
            ? `Saved and scheduled (${nextRecord?.slots ?? 49} slots, 8:00 AM–8:00 PM).`
            : `Saved. ${issue ?? 'Scheduling incomplete.'}`,
        })
        if (issue) {
          reportTemplateProgress(run, issue)
          onNotify?.(issue, true)
        } else if (outcome) {
          reportTemplateProgress(run, `Scheduled ${outcome.totalSlots} slots.`)
          onNotify?.(`Scheduled "${title}" across ${outcome.tabs.length} tabs (${outcome.totalSlots} slots, ${outcome.totalPublished}/${outcome.tabs.length} published).`)
        } else if (fullyScheduled) {
          reportTemplateProgress(run, 'Schedule confirmed.')
        }
      } catch (reason) {
        const message = errorMessage(reason)
        upsertRun({ ...run, scheduling: false, scheduleError: message })
        reportTemplateProgress(run, message)
        onNotify?.(message, true)
      } finally {
        setSchedulingKeys(previous => {
          const { [run.key]: _, ...rest } = previous
          return rest
        })
      }
    }))
  }

  async function prepareTemplates(targetJobs = templateJobs, workflow = { date, timezone: timeZone, scheduled: false }) {
    const { date, timezone: timeZone } = workflow
    const candidateJobs = targetJobs.filter(job => !runningJobsRef.current.has(job.firstKey))
    if (!candidateJobs.length || startingPrepareRef.current || savingPhotoFolder || checkingSave || removingResult) return
    startingPrepareRef.current = true
    let jobsToRun = candidateJobs
    try {
      const [savesStorage, postState] = await Promise.all([
        chrome.storage.local.get(templateSavesKey),
        readPostScheduleState(),
      ])
      const storedSaves = savesStorage[templateSavesKey] as TemplateSaves | undefined
      const saveMap = new Map((storedSaves?.date === date ? storedSaves.entries : []).map(save => [save.key, save]))
      const isSavedAndScheduled = (key: string) => {
        const save = saveMap.get(key)
        if (!save || save.savedId === undefined) return false
        return isTemplateFullyScheduled(scheduleRecordForRun(
          templateSaveResult(save),
          postState.entries,
          postState.scheduledRecords ?? {},
          date,
          timeZone,
        ))
      }
      jobsToRun = candidateJobs.filter(job =>
        !runningJobsRef.current.has(job.firstKey) &&
        !(isSavedAndScheduled(job.firstKey) && isSavedAndScheduled(job.secondKey)),
      )
    } finally {
      startingPrepareRef.current = false
    }
    if (!jobsToRun.length) return
    const runKeys = new Set(jobsToRun.map(job => job.firstKey))
    for (const key of runKeys) runningJobsRef.current.add(key)
    setRunningJobs(previous => {
      const next = { ...previous }
      for (const key of runKeys) next[key] = true
      return next
    })
    const setStages = (keysList: Iterable<string>, stage?: string) => setJobStages(previous => {
      const next = { ...previous }
      for (const key of keysList) {
        if (stage) next[key] = stage
        else delete next[key]
      }
      return next
    })
    setStages(runKeys, 'Checking Skipthegames access…')
    reportProgress(runKeys, 'Checking Skipthegames access…')
    setTemplateError('')
    setTemplatePairErrors(previous => {
      const next = { ...previous }
      for (const key of runKeys) delete next[key]
      return next
    })
    const order = new Map((workflow.scheduled ? targetJobs : templateJobs).flatMap(job => [job.firstKey, job.secondKey]).map((key, index) => [key, index]))
    const update = (entry: TemplateRun) => setTemplateRuns(previous => {
      const index = previous.findIndex(item => item.key === entry.key)
      return index < 0 ? [...previous, entry].sort((left, right) => (order.get(left.key) ?? 0) - (order.get(right.key) ?? 0)) :
        previous.map(item => item.key === entry.key ? entry : item)
    })
    try {
      const permissions = { origins: templateOrigins }
      if (!await chrome.permissions.contains(permissions) && (workflow.scheduled || !await chrome.permissions.request(permissions))) {
        throw new Error('Chrome needs access to Skipthegames to prepare templates.')
      }
      let photoFolder: ReturnType<typeof modelPhotoFolderStore.read> | undefined
      setStages(runKeys, 'Loading Skipthegames templates…')
      reportProgress(runKeys, 'Loading existing templates from Skipthegames…')
      const keys = new Set(jobsToRun.flatMap(job => [job.firstKey, job.secondKey]))
      const storage = await chrome.storage.local.get([templateSavesKey, legacyHiddenResultsKey])
      const stored = storage[templateSavesKey] as TemplateSaves | undefined
      const legacy = storage[legacyHiddenResultsKey] as HiddenTemplateResults | undefined
      const hidden = new Set(legacy?.date === date ? legacy.keys : [])
      const saves = new Map((stored?.date === date ? stored.entries : []).filter(save => keys.has(save.key)).map(save => [save.key, save]))
      const allSavedIds = new Set((stored?.date === date ? stored.entries : []).flatMap(save => save.savedId === undefined ? [] : [save.savedId]))
      if (!templatesLoadRef.current) {
        templatesLoadRef.current = (async () => {
          const fresh = await loadAccountTemplates(true).catch(() => undefined)
          const templates = fresh ?? await loadAccountTemplates()
          return { fresh, templates }
        })().finally(() => { templatesLoadRef.current = undefined })
      }
      const { fresh, templates } = await templatesLoadRef.current
      const listed = new Map(templates.map(item => [item.id, item]))
      async function writeSave(key: string, save?: TemplateSave) {
        await navigator.locks.request(templateSavesKey, async () => {
          const current = (await chrome.storage.local.get(templateSavesKey))[templateSavesKey] as TemplateSaves | undefined
          const base = current?.date === date ? current.entries : []
          const entries = base.filter(entry => entry.key !== key)
          if (save) entries.push(save)
          await chrome.storage.local.set({ [templateSavesKey]: { date, entries } satisfies TemplateSaves })
          if (save) saves.set(key, save)
          else saves.delete(key)
        })
      }
      const kept = new Map<string, TemplateRun>()
      const editable = new Set<string>()
      for (const save of [...saves.values()]) {
        if (!keys.has(save.key)) continue
        const run = templateRuns.find(run => run.key === save.key)
        const id = save.savedId ?? listedTemplateId(templates, save, date) ??
          await savedTemplateOnTab(save.confirmationTabId ?? run?.tabId, save.title, save.previousIds)
        if (hidden.has(save.key) && fresh && (id === undefined || !listed.has(id))) {
          await writeSave(save.key)
          continue
        }
        if (id !== undefined && save.savedId === undefined) {
          await writeSave(save.key, { ...save, savedId: id })
          await closeSavedTemplateTab(save.confirmationTabId ?? run?.tabId, id)
        }
        kept.set(save.key, templateSaveResult({ ...save, savedId: id }, run))
      }
      for (const run of templateRuns) {
        if (!keys.has(run.key) || hidden.has(run.key) || kept.has(run.key) || run.tabId === undefined) continue
        const tab = await chrome.tabs.get(run.tabId).catch(() => undefined)
        const stage = templatePageStage(tab?.url)
        if (stage) kept.set(run.key, run)
        if (stage === 'draft') editable.add(run.key)
      }
      if (legacy?.date === date && fresh) {
        const remaining = legacy.keys.filter(key => !keys.has(key))
        if (remaining.length) await chrome.storage.local.set({ [legacyHiddenResultsKey]: { date, keys: remaining } })
        else await chrome.storage.local.remove(legacyHiddenResultsKey)
      } else if (legacy && legacy.date !== date) await chrome.storage.local.remove(legacyHiddenResultsKey)
      setTemplateRuns(previous => [...previous.filter(run => !keys.has(run.key)), ...kept.values()]
        .sort((left, right) => (order.get(left.key) ?? 0) - (order.get(right.key) ?? 0)))
      const savedIds = new Set([...allSavedIds, ...[...saves.values()].flatMap(save => save.savedId === undefined ? [] : [save.savedId])])
      const cityPlans = new Map<string, ReturnType<typeof resolvePostingCities>>()
      const earlierOpenings = new Map([...kept.values()].flatMap(run => run.openingPattern ? [[run.key, run.openingPattern] as const] : []))
      function planCities(city: string, exclude: string[]) {
        const key = JSON.stringify([city, exclude])
        const saved = cityPlans.get(key)
        if (saved) return saved
        const plan = resolvePostingCities(city, timeZone, exclude).catch(reason => {
          cityPlans.delete(key)
          throw reason
        })
        cityPlans.set(key, plan)
        return plan
      }
        async function preparePair(job: typeof templateJobs[number], readSource: () => ReturnType<typeof readModelTemplateSource>) {
          let library: ReturnType<typeof loadModelPhotos> | undefined
          const readLibrary = () => (library ??= (photoFolder ??= modelPhotoFolderStore.read()).then(folder => {
            if (!folder) throw new Error('Choose the Model pics folder before preparing templates.')
            return loadModelPhotos(job.model.name, folder)
          }))
          async function readPhotoSet(
            entry: Pick<TemplateRun, 'key' | 'model' | 'city' | 'number'>,
            otherFingerprintsOverride?: readonly string[],
          ) {
            const approved = await readLibrary()
            if (approved.libraryError) throw new Error(approved.libraryError)
            const current = kept.get(entry.key)
            const other = kept.get(entry.number === 1 ? job.secondKey : job.firstKey)
            const photos = photosForTemplate(
              approved.photos,
              entry.number,
              otherFingerprintsOverride ?? other?.photoFingerprints,
              current?.photoFingerprints,
            )
            return { ...approved, photos }
          }
          const pairEarlierOpenings = () => [...earlierOpenings].flatMap(([key, opening]) =>
            key === job.firstKey || key === job.secondKey ? [] : [opening])
          async function prepare(
            entry: Pick<TemplateRun, 'key' | 'model' | 'city' | 'number'>,
            geography: { cities: PostingCity[]; note?: string },
            unavailable: PostingCity[] = [],
            otherFingerprintsOverride?: readonly string[],
          ) {
            update({ ...entry, message: 'Selecting photos from Model pics…' })
            reportTemplateProgress(entry, 'Selecting model photos…')
            try {
              if (!geography.cities.length) throw new Error(geography.note ?? 'No posting locations were found.')
              const selection = await readPhotoSet(entry, otherFingerprintsOverride)
              const reference = await readSource()
              update({ ...entry, message: 'Checking the posting locations and preparing the draft…' })
              const result = await prepareModelTemplate(reference, {
                date, timezone: timeZone, titleIndex: order.get(entry.key) ?? 0, titleCity: job.city,
              }, geography, { read: pairEarlierOpenings, reserve: pattern => earlierOpenings.set(entry.key, pattern) }, selection,
              message => {
                update({ ...entry, message })
                reportTemplateProgress(entry, message)
              })
              const cities = [...result.cities, ...unavailable.map(place => ({ ...place, added: false, unavailable: true }))]
              const run: TemplateRun = {
                ...entry,
                ...result,
                error: Boolean(result.photoError),
                cities,
                previousIds: templateIdsForTitle(templates, result.copy.title),
                photoFingerprints: selection.photos.flatMap(photo => photo.fingerprints),
              }
              kept.set(run.key, run)
              editable.add(run.key)
              update(run)
              return run.error ? undefined : run
            } catch (reason) {
              earlierOpenings.delete(entry.key)
              reportTemplateProgress(entry, errorMessage(reason))
              update({ ...entry, error: true, message: errorMessage(reason) })
            }
          }
          const entry = { model: job.model.name, city: job.city }
          setStages([job.firstKey], 'Preparing photos…')
          const photoCatalog = await readLibrary()
          if (photoCatalog.libraryError) throw new Error(photoCatalog.libraryError)
          await Promise.all([job.firstKey, job.secondKey].map(async key => {
            const run = kept.get(key)
            if (run?.tabId === undefined || !editable.has(key)) return
            update({ ...run, error: false, message: 'Uploading model photos to draft…' })
            reportTemplateProgress(run, 'Uploading model photos to the existing draft…')
            try {
              const reference = await readSource()
              const selection = await readPhotoSet(run)
              const attached = await attachTemplatePhotos(run.tabId, selection.photos)
              const photoBadge = formatPhotoAttachmentStatus(reference.name, selection, attached).trim()
              const failed = Boolean(selection.photos.length && (attached.attached === 0 || attached.attachFailed > 0))
              const updated = {
                ...run,
                error: failed,
                photoBadge,
                message: photoBadge,
                photoFingerprints: selection.photos.flatMap(photo => photo.fingerprints),
              }
              kept.set(key, updated)
              update(updated)
            } catch (reason) {
              update({ ...run, error: true, message: 'Could not attach photos. ' + errorMessage(reason) })
            }
          }))
          const existingFirst = kept.get(job.firstKey)
          const existingSecond = kept.get(job.secondKey)
          if (existingFirst && existingSecond) return
          const scheduledKey = postingCityKey(job.city)
          const firstSavedCities = selectedPostingCities(existingFirst)
          const secondSavedCities = existingSecond?.reused ? [] : selectedPostingCities(existingSecond)
          if (secondSavedCities.some(city => postingCityKey(city) === scheduledKey)) {
            throw new Error(`Template 2 already uses ${job.city}. That city belongs on Template 1.`)
          }
          const exclude = [...new Set([...job.model.locations, ...firstSavedCities, ...secondSavedCities].map(postingCityKey))]
            .filter(city => city !== scheduledKey)
          setStages([job.firstKey], 'Finding posting cities & reading source…')
          reportProgress([job.firstKey], `Finding posting cities near ${job.city} and reading the source template…`)
          const plan = await Promise.all([planCities(job.city, exclude), readSource()]).then(async ([{ cities, origin }, reference]) => {
            setStages([job.firstKey], 'Checking Skipthegames posting cities…')
            const available = await availablePostingCities(cities, reference.draft.category)
            const [scheduled, ...nearby] = available.cities
            if (!scheduled) throw new Error('Skipthegames did not offer the scheduled posting city.')
            let extra = ''
            if (nearby.filter(isPreferredPostingCity).length < targetNearbyPostingCities) {
              setStages([job.firstKey], 'Verifying extra nearby cities…')
              const alternatives = await resolvePickerPostingCities(scheduled, origin, available.groups,
                [...exclude, ...cities.map(city => city.city)]).catch(reason => {
                extra = ' ' + errorMessage(reason)
                return []
              })
              nearby.push(...alternatives)
              nearby.sort(comparePostingCities)
            }
            return { cities: [scheduled, ...nearby], unavailable: available.unavailable, note: extra.trim() || undefined }
          }).catch(reason => ({ cities: [], unavailable: [], note: errorMessage(reason) }))
          if (!plan.cities.length) throw new Error(plan.note ?? 'No posting locations were found.')
          setStages([job.firstKey], undefined)
          const { first, second } = splitPostingCities(plan.cities, firstSavedCities, secondSavedCities)
          if (!existingSecond && !second.length) throw new Error(plan.note ?? 'No separate nearby city qualified for Template 2.')
          const secondCity = second[0]?.city
          if (!existingFirst && !existingSecond && secondCity) {
            const plannedFirst = photosForTemplate(photoCatalog.photos, 1)
            const firstFingerprints = plannedFirst.flatMap(photo => photo.fingerprints)
            await Promise.all([
              prepare({ ...entry, key: job.firstKey, number: 1 }, { ...plan, cities: first }, plan.unavailable),
              prepare({ ...entry, key: job.secondKey, city: secondCity, number: 2 }, { ...plan, cities: second }, undefined, firstFingerprints),
            ])
            return
          }
          const primary = existingFirst ?? await prepare({ ...entry, key: job.firstKey, number: 1 }, { ...plan, cities: first }, plan.unavailable)
          if (existingSecond) return
          if (!primary || !secondCity) {
            update({ ...entry, key: job.secondKey, number: 2, error: true, message: primary
              ? plan.note ?? 'No separate nearby city was verified for Template 2.' : 'Skipped because Template 1 failed. Retry template preparation.' })
            return
          }
          await prepare({ ...entry, key: job.secondKey, city: secondCity, number: 2 }, { ...plan, cities: second }, existingFirst ? plan.unavailable : undefined)
        }
        async function finalize(run: TemplateRun) {
          const { key, tabId, model, city, number, cities, openingPattern, copy, previousIds, photoBadge, photoFingerprints } = run
          if (tabId === undefined || !copy || saves.has(key)) return
          update({ ...run, error: false, message: 'Saving your template on Skipthegames…' })
          reportTemplateProgress(run, 'Saving the template on Skipthegames…')
          const save: TemplateSave = { key, model, city, number, cities, openingPattern, photoBadge, photoFingerprints, title: copy.title,
            previousIds: previousIds ?? templateIdsForTitle(templates, copy.title), confirmationTabId: tabId, baselineBeforeProofread: true }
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
            reportTemplateProgress(run, 'Checking that Skipthegames saved the template…')
            const savedId = await confirmTemplateSave(save, date, 4)
            if (savedId !== undefined) {
              const confirmed = { ...save, savedId }
              await writeSave(key, confirmed)
              const closed = await closeSavedTemplateTab(tabId, savedId, true)
              reportTemplateProgress(run, closed ? 'Template saved. Creation tab closed.' : 'Template saved.')
              const savedRun = templateSaveResult(confirmed, run)
              kept.set(key, savedRun)
              update(savedRun)
              return savedRun
            }
            const pendingRun = templateSaveResult(save, run)
            reportTemplateProgress(run, pendingRun.message)
            kept.set(key, pendingRun)
            update(pendingRun)
            return pendingRun
          } catch (reason) {
            const fallback = saves.has(key) ? templateSaveResult(save, run) : { ...run, error: true, message: errorMessage(reason) }
            reportTemplateProgress(run, fallback.message)
            kept.set(key, fallback)
            update(fallback)
            return fallback
          }
        }
        async function processPair(job: typeof templateJobs[number]) {
          const { matches } = findTemplate(templates, job.model.name, job.city)
          const slots = [[job.firstKey, 1], [job.secondKey, 2]] as const
          for (const [key, number] of slots) {
            if (saves.has(key)) continue
            const existing = matches.find(template => !savedIds.has(template.id))
            if (!existing) break
            savedIds.add(existing.id)
            const save: TemplateSave = {
              key, number, model: job.model.name, city: job.city, title: existing.title, savedId: existing.id, previousIds: [], reused: true,
            }
            try { await writeSave(key, save) }
            catch (error) { savedIds.delete(existing.id); throw error }
            const run = templateSaveResult(save)
            kept.set(key, run)
            update(run)
            reportTemplateProgress(run, run.message)
          }
          let source: ReturnType<typeof readModelTemplateSource> | undefined
          const readSource = () => (source ??= readModelTemplateSource(templates, job.model, job.city, savedIds))
          try {
            if (slots.some(([key]) => !saves.has(key))) await preparePair(job, readSource)
          }
          finally {
            const reference = await source?.catch(() => undefined)
            if (reference) await closeTemplateSourceTab(reference.tabId, reference.url)
          }
          const pair = [kept.get(job.firstKey), kept.get(job.secondKey)].filter(run => run !== undefined)
          const drafts = pair.filter(run => !saves.has(run.key))
          const scheduleOne = (entry: TemplateRun) => scheduleSavedRuns([entry], date, updated => {
            kept.set(updated.key, updated)
            update(updated)
          }, timeZone)
          const alreadySavedRuns = pair.filter((run): run is TemplateRun => Boolean(saves.has(run.key) && run.savedId !== undefined))
          const scheduledAlready = alreadySavedRuns.length
            ? Promise.all(alreadySavedRuns.map(scheduleOne))
            : Promise.resolve()

          if (drafts.length) {
            if (pair.length !== 2 || pair.some(run => run.error)) {
              for (const run of drafts) {
                if (!run.error) update({ ...run, error: false, message: 'Draft ready. Saving waits until both templates are ready to proofread.' })
              }
              await scheduledAlready
              return
            }
            const scheduled = postingCityKey(job.city)
            const assignedCities = pair.filter(run => !run.reused).flatMap(selectedPostingCities).map(postingCityKey)
            if (new Set(assignedCities).size !== assignedCities.length) throw new Error('Each posting city must be assigned to one template.')
            for (const run of drafts) {
              const assigned = selectedPostingCities(run).map(postingCityKey)
              if (assigned.includes(scheduled) !== (run.number === 1) || !assigned.length || assigned.length > maxCitiesPerTemplate) {
                throw new Error(`Template ${run.number} needs up to ${maxCitiesPerTemplate} distinct posting cities. ${job.city} belongs on Template 1.`)
              }
            }
            const proofreadResults = await Promise.all(drafts.map(async run => {
              try {
                if (run.tabId === undefined || !run.copy) throw new Error('Could not find the prepared draft.')
                update({ ...run, error: false, message: 'Opening the proofread page on Skipthegames…' })
                reportTemplateProgress(run, 'Checking the proofread page…')
                await createTemplateProofread(run.tabId, run.copy.title, run.copy.titleCity, selectedPostingCities(run))
                return run
              } catch (reason) {
                const failedRun = { ...run, error: true, message: errorMessage(reason) }
                reportTemplateProgress(run, failedRun.message)
                kept.set(run.key, failedRun)
                update(failedRun)
                return undefined
              }
            }))
            const proofread = proofreadResults.filter((run): run is TemplateRun => Boolean(run))
            if (proofread.length === drafts.length) {
              await Promise.all([
                scheduledAlready,
                ...proofread.map(async run => {
                  const finalized = await finalize(run)
                  if (finalized?.savedId !== undefined) await scheduleOne(finalized)
                }),
              ])
              return
            }
            for (const run of proofread) {
              update({ ...run, error: false, message: 'Proofread page ready. Saving waits until both templates pass the proofread check.' })
            }
          }
          await scheduledAlready
        }
      await Promise.allSettled(jobsToRun.map(async job => {
        try {
          await navigator.locks.request(`${templateWorkLock}:${job.firstKey}`, { ifAvailable: true }, async lock => {
            if (!lock) throw new Error('Templates for this model are already being prepared.')
            await processPair(job)
          })
        } catch (reason) {
          reportProgress([job.firstKey], errorMessage(reason))
          setTemplatePairErrors(previous => ({ ...previous, [job.firstKey]: errorMessage(reason) }))
        } finally {
          runningJobsRef.current.delete(job.firstKey)
          setStages([job.firstKey], undefined)
          setRunningJobs(previous => {
            const { [job.firstKey]: _, ...rest } = previous
            return rest
          })
        }
      }))
    } catch (reason) {
      reportProgress(runKeys, errorMessage(reason))
      setTemplateError(errorMessage(reason))
      for (const key of runKeys) runningJobsRef.current.delete(key)
      setStages(runKeys, undefined)
      setRunningJobs(previous => {
        const next = { ...previous }
        for (const key of runKeys) delete next[key]
        return next
      })
      if (workflow.scheduled) throw reason
    }
  }

  function openTemplate(run: TemplateRun) {
    const opened = run.savedId !== undefined ? chrome.tabs.create({ url: savedTemplateUrl(run.savedId) }) :
      run.tabId !== undefined ? chrome.tabs.update(run.tabId, { active: true }) : undefined
    void opened?.catch(() => setTemplateError('Could not open that template.'))
  }

  async function checkTemplateSave(run: TemplateRun) {
    if (preparingTemplate || checkingSave || removingResult || anyScheduling) return
    setCheckingSave(run.key)
    setTemplateError('')
    reportTemplateProgress(run, 'Checking the template save…')
    let confirmedRun: TemplateRun | undefined
    try {
      await navigator.locks.request(templateWorkLock, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error('Template work is already running in another tab.')
        const stored = (await chrome.storage.local.get(templateSavesKey))[templateSavesKey] as TemplateSaves | undefined
        if (stored?.date !== date) return
        const save = stored.entries.find(entry => entry.key === run.key)
        if (!save) return
        const savedId = save.savedId ?? await confirmTemplateSave({ ...save, confirmationTabId: save.confirmationTabId ?? run.tabId }, date, 2)
        const checked = { ...save, savedId }
        if (savedId !== undefined && save.savedId === undefined) {
          const entries = stored.entries.map(entry => entry.key === save.key ? checked : entry)
          await chrome.storage.local.set({ [templateSavesKey]: { date, entries } satisfies TemplateSaves })
        }
        const result = templateSaveResult(checked, run)
        setTemplateRuns(previous => previous.map(entry => entry.key === run.key ? result : entry))
        if (result.savedId !== undefined) {
          if (save.savedId === undefined) await closeSavedTemplateTab(save.confirmationTabId ?? run.tabId, result.savedId)
          confirmedRun = result
        }
        reportTemplateProgress(run, result.message)
      })
      if (confirmedRun) {
        await scheduleSavedRuns([confirmedRun], date)
      }
    } catch (reason) {
      setTemplateError(errorMessage(reason))
    } finally {
      setCheckingSave(undefined)
    }
  }

  async function scheduleSingleTemplate(run: TemplateRun) {
    if (preparingTemplate || checkingSave || removingResult || Boolean(schedulingKeys[run.key]) || run.savedId === undefined) return
    setTemplateError('')
    try {
      await scheduleSavedRuns([run], date)
    } catch (reason) {
      setTemplateError(errorMessage(reason))
    }
  }

  async function removeTemplateResult(key: string) {
    if (preparingTemplate || checkingSave || removingResult || anyScheduling) return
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
      if (area !== 'local') return
      if (modelScheduleResultKey in changes) {
        const next = changes[modelScheduleResultKey].newValue as ModelScheduleResult | undefined
        setResult(next)
        if (next && !next.error) setError('')
        if (next?.feed) setFeed(next.feed)
      }
      if (templateDailyKey in changes) setDailySchedule(changes[templateDailyKey].newValue as TemplateDailySchedule | undefined)
      if (templateDailyStatusKey in changes) setDailyStatus(changes[templateDailyStatusKey].newValue as TemplateDailyStatus | undefined)
      if (POST_SCHEDULE_STORAGE_KEY in changes) {
        const nextPostState = changes[POST_SCHEDULE_STORAGE_KEY].newValue as PostScheduleState | undefined
        setScheduledRecords(nextPostState?.scheduledRecords ?? {})
        setScannedEntries(Array.isArray(nextPostState?.entries) ? nextPostState.entries : [])
      }
    }
    chrome.storage.onChanged.addListener(change)
    void chrome.storage.local.get([
      modelScheduleSettingsKey, modelScheduleResultKey, templateSavesKey, legacyHiddenResultsKey, POST_SCHEDULE_STORAGE_KEY, templateDailyKey, templateDailyStatusKey,
    ]).then(values => {
      if (!mounted) return
      const saved = values[modelScheduleSettingsKey] as ModelScheduleSettings | undefined
      const latest = values[modelScheduleResultKey] as ModelScheduleResult | undefined
      const saves = values[templateSavesKey] as TemplateSaves | undefined
      const legacy = values[legacyHiddenResultsKey] as HiddenTemplateResults | undefined
      const postState = values[POST_SCHEDULE_STORAGE_KEY] as PostScheduleState | undefined
      setScheduledRecords(postState?.scheduledRecords ?? {})
      setScannedEntries(Array.isArray(postState?.entries) ? postState.entries : [])
      setSettings(saved)
      const daily = values[templateDailyKey] as TemplateDailySchedule | undefined
      setDailySchedule(daily)
      setDailyTime(daily?.time ?? '')
      setDailyStatus(values[templateDailyStatusKey] as TemplateDailyStatus | undefined)
      if (saved?.refreshTime) setRefreshTime(saved.refreshTime)
      setResult(latest)
      if (latest?.feed) setFeed(latest.feed)
      if (saves) setTemplateRuns(previous => previous.length ? previous : saves.entries.filter(save =>
        legacy?.date !== saves.date || !legacy.keys.includes(save.key)).map(save => templateSaveResult(save)))
      if (saves?.entries.some(save => save.savedId === undefined)) {
        void reconcileTemplateSaves(saves.date).then(confirmed => {
          if (!mounted || !confirmed.length) return
          const byKey = new Map(confirmed.map(save => [save.key, save]))
          setTemplateRuns(previous => previous.map(run => {
            const save = byKey.get(run.key)
            return save ? templateSaveResult(save, run) : run
          }))
        }).catch(() => undefined)
      }
      setReady(true)
      if (!latest?.feed || latest.error || modelScheduleDate(saved?.timezone ?? defaultModelScheduleZone, new Date(latest.checkedAt)) !== modelScheduleDate(saved?.timezone ?? defaultModelScheduleZone)) {
        setLoading(true)
        void chrome.runtime.sendMessage({ channel: 'model-schedule' }).then(response => {
          if (!response?.ok) throw new Error(response?.error || 'Could not refresh today’s schedule.')
        }).catch(reason => { if (mounted) setError(errorMessage(reason)) })
          .finally(() => { if (mounted) setLoading(false) })
      }
    }).catch(reason => { if (mounted) setSettingsError(errorMessage(reason)) })
    return () => { mounted = false; chrome.storage.onChanged.removeListener(change) }
  }, [])

  const runDailyRef = useRef<() => Promise<void>>(async () => {})
  runDailyRef.current = async () => {
    if (!await takeTemplateDailyRun()) return
    setStartingDaily(true)
    try {
      const connection = settings ?? { url: defaultModelScheduleUrl, timezone: defaultModelScheduleZone }
      const fresh = await fetchModelSchedule(connection)
      const workflowDate = modelScheduleDate(fresh.timezone)
      const jobs = modelTemplateJobs(modelsForDate(fresh, workflowDate), workflowDate)
      setSelectedDate('')
      await chrome.storage.local.set({ [modelScheduleResultKey]: { feed: fresh, checkedAt: Date.now() } satisfies ModelScheduleResult })
      if (!jobs.length) {
        await recordTemplateDailyStatus('No models scheduled for today.')
        return
      }
      await prepareTemplates(jobs, { date: workflowDate, timezone: fresh.timezone, scheduled: true })
      const saved = (await chrome.storage.local.get(templateSavesKey))[templateSavesKey] as TemplateSaves | undefined
      const state = await readPostScheduleState()
      const byKey = new Map((saved?.date === workflowDate ? saved.entries : []).map(save => [save.key, save]))
      const scheduled = jobs.flatMap(job => [job.firstKey, job.secondKey]).filter(key => {
        const save = byKey.get(key)
        return save && isTemplateFullyScheduled(scheduleRecordForRun(templateSaveResult(save),
          state.entries, state.scheduledRecords ?? {}, workflowDate, fresh.timezone))
      }).length
      await recordTemplateDailyStatus(`Scheduled ${scheduled} of ${jobs.length * 2} templates.`)
    } catch (reason) {
      await recordTemplateDailyStatus(errorMessage(reason))
    } finally {
      setStartingDaily(false)
    }
  }

  useEffect(() => {
    if (!active || !ready || !dailySchedule || startingDaily || preparingTemplate || anyScheduling) return
    const check = () => void runDailyRef.current().catch(reason => setSettingsError(errorMessage(reason)))
    check()
    const timer = window.setTimeout(check, Math.max(0, dailySchedule.nextRunAt - Date.now()))
    window.addEventListener('focus', check)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', check)
    }
  }, [active, ready, dailySchedule, startingDaily, preparingTemplate, anyScheduling])

  async function updateDailySchedule(enable: boolean) {
    setSavingDaily(true)
    setSettingsError('')
    try {
      if (enable) {
        const api = hostPermission(settings?.url ?? defaultModelScheduleUrl)
        if (!await chrome.permissions.request({ origins: [...templateOrigins, ...api.origins] })) {
          throw new Error('Allow Chrome access to Skipthegames and the schedule API to run the daily workflow.')
        }
      }
      await saveTemplateDailySchedule(enable ? dailyTime : undefined)
    } catch (reason) { setSettingsError(errorMessage(reason)) }
    finally { setSavingDaily(false) }
  }

  async function saveRefresh(event: FormEvent) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setSettingsError('')
    try {
      const endpoint = new URL(settings?.url ?? defaultModelScheduleUrl)
      const zone = settings?.timezone ?? defaultModelScheduleZone
      modelScheduleDate(zone)
      if (endpoint.username || endpoint.password || endpoint.hash) throw new Error('Enter the API URL without login credentials or a fragment.')
      if (!await chrome.permissions.request(hostPermission(endpoint.href))) throw new Error('Chrome needs access to the schedule API.')
      const nextToken = settings?.token
      if (nextToken && endpoint.protocol !== 'https:') throw new Error('Bearer authentication requires an HTTPS API URL.')
      const next = { url: endpoint.href, timezone: zone, token: nextToken, refreshTime }
      const feed = await fetchModelSchedule(next)
      await chrome.storage.local.set({
        [modelScheduleSettingsKey]: next,
        [modelScheduleResultKey]: { feed, checkedAt: Date.now() } satisfies ModelScheduleResult,
      })
      setSettings(next)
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
      if (!settings) return
      const next = { ...settings, refreshDisabled: true }
      await chrome.storage.local.set({ [modelScheduleSettingsKey]: next })
      setSettings(next)
    } catch (reason) {
      setSettingsError(errorMessage(reason))
    } finally {
      setSaving(false)
    }
  }

  async function clearAllStorage() {
    if (clearingStorage || preparingTemplate || savingPhotoFolder || checkingSave || removingResult || anyScheduling) return
    setClearingStorage(true)
    setError('')
    setTemplateError('')
    try {
      const response = await chrome.runtime.sendMessage({ channel: 'reset-storage' }).catch(() => undefined)
      if (!response?.ok) {
        await clearAllExtensionStorage()
        await chrome.storage.local.set({ storageResetEpoch })
      }
      location.reload()
    } catch (reason) {
      setError(errorMessage(reason))
      setClearingStorage(false)
    }
  }

  function renderTemplateCell(number: 1 | 2, run?: TemplateRun, rowPreparing = preparingTemplate) {
    if (!run) return <td role="cell" data-label={`Template ${number}`} className="schedule-empty-template">—</td>
    const cityCount = selectedPostingCities(run).length
    const scheduleRecord = scheduleRecordForRun(run, scannedEntries, scheduledRecords, date, timeZone)
    const fullyScheduled = isTemplateFullyScheduled(scheduleRecord)
    const busy = rowPreparing || Boolean(checkingSave || removingResult || schedulingKeys[run.key])
    const details = [run.cities?.length ? `${cityCount} posting ${cityCount === 1 ? 'city' : 'cities'}` : '', run.photoBadge].filter(Boolean).join(' · ')
    return <td role="cell" data-label={`Template ${number}`} className="schedule-template-result" title={details || undefined}>
      <div className="schedule-template-result-head">
        {run.tabId !== undefined || run.savedId !== undefined ?
          <button type="button" className="link-button" aria-label={`Open Template ${run.number} for ${run.model} in ${run.city}`} onClick={() => openTemplate(run)}>
            {run.city}
          </button> : <strong>{run.city}</strong>}
        {run.savedId !== undefined && (run.reused || !fullyScheduled) && (run.reused
          ? <span className="template-reused-badge" data-tooltip="Reused existing template" aria-label="Reused existing template" tabIndex={0}>R</span>
          : <span>Saved</span>)}
      </div>
      <div className="schedule-template-result-actions">
        {scheduleRecord && <span className={fullyScheduled ? 'post-status-scheduled' : 'post-status-partial'}>
          <CheckCircle2 size={13} aria-hidden="true" />
          {fullyScheduled ? `Scheduled (${scheduleRecord.slots} slots)` : `Partial (${scheduleRecord.published}/${scheduleRecord.tabs})`}
        </span>}
        {run.pendingSave && <button type="button" className="link-button" disabled={busy || anyScheduling}
          aria-label={`Check save for Template ${run.number} for ${run.model} in ${run.city}`}
          onClick={() => void checkTemplateSave(run)}>{checkingSave === run.key ? 'Checking…' : 'Check save'}</button>}
        {run.savedId !== undefined && !fullyScheduled && <button type="button" className="link-button" disabled={busy}
          aria-label={`Schedule Template ${run.number} for ${run.model} in ${run.city}`}
          onClick={() => void scheduleSingleTemplate(run)}>{schedulingKeys[run.key] ? 'Scheduling…' : scheduleRecord || run.scheduleError ? 'Retry scheduling' : 'Schedule posts'}</button>}
        <button type="button" className="button secondary small" aria-label={`Remove Template ${run.number} for ${run.model} in ${run.city} from Schedules`}
          title="Clear this result so the template can be created again" disabled={busy || anyScheduling}
          onClick={() => void removeTemplateResult(run.key)}>{removingResult === run.key ? 'Removing…' : 'Remove result'}</button>
      </div>
      {run.error && <p className="notice error schedule-result-error" role="alert">{run.message}</p>}
      {run.scheduleError && <p className="notice error schedule-result-error" role="alert">{run.scheduleError}</p>}
    </td>
  }

  return <>
    <header className="schedules-heading">
      <p><time dateTime={date}>{displayDate}</time><span aria-hidden="true">•</span>{timeZone.replaceAll('_', ' ')}</p>
      <div className="schedule-date-controls" role="group" aria-label="Schedule date">
        <button type="button" className="button secondary small" disabled={clearingStorage || preparingTemplate}
          onClick={() => void clearAllStorage()}>{clearingStorage ? 'Clearing…' : 'Clear storage'}</button>
        <button className="schedule-today" onClick={() => setSelectedDate('')} disabled={date === today}>Today</button>
        <div className="schedule-date-stepper">
          <button aria-label="Previous day" onClick={() => moveDate(-1)}><ChevronLeft /></button>
          <div className="schedule-date-field">
            <input aria-label="Schedule day" type="date" value={date} onChange={event => {
              const value = event.currentTarget.value
              if (!value || /^\d{4}-\d{2}-\d{2}$/.test(value)) setSelectedDate(value)
            }} />
            <span aria-hidden="true">{date.split('-').reverse().join('-')}</span>
          </div>
          <button aria-label="Next day" onClick={() => moveDate(1)}><ChevronRight /></button>
        </div>
      </div>
    </header>
    {loading && <p className="schedule-feedback" role="status">Refreshing model schedules…</p>}
    {visibleScheduleError && <p className="notice error" role="alert">{visibleScheduleError}</p>}
    <div className="schedule-overview">
      <section className="panel schedule-models" aria-labelledby="schedule-models-title">
        <div className="panel-head">
          <h2 id="schedule-models-title">Manual run</h2>
          <div className="schedule-panel-meta">
            {date === today && models.length > 0 && <span className="schedule-reused-legend">
              <span className="template-reused-badge" aria-hidden="true">R</span>
              Reused existing template
            </span>}
            {feed && <span className="schedule-model-count">{models.length} {models.length === 1 ? 'model' : 'models'}</span>}
          </div>
        </div>
        {templateError && <p className="notice error" role="alert">{templateError}</p>}
        {models.length > 0 ? <div className="schedule-table model-results-table">
          <table role="table" className={date === today ? 'schedule-table-with-progress' : undefined}>
            <thead role="rowgroup"><tr role="row"><th scope="col">Model</th><th scope="col">Scheduled location</th>{date === today && <>
              <th scope="col">Template 1</th><th scope="col">Template 2</th><th scope="col">Progress</th>
            </>}</tr></thead>
            <tbody role="rowgroup">{models.flatMap(model => model.locations.map(city => {
              const job = templateJobs.find(job => job.model.id === model.id && job.city === city)
              const first = templateRuns.find(run => run.key === job?.firstKey)
              const second = templateRuns.find(run => run.key === job?.secondKey)
              const shownRuns = [first, second].filter(run => run !== undefined)
              const saved = shownRuns.filter(run => run.savedId !== undefined).length
              const scheduledRecordsForRow = shownRuns
                .map(run => scheduleRecordForRun(run, scannedEntries, scheduledRecords, date, timeZone))
                .filter((rec): rec is ScheduledRecord => isTemplateFullyScheduled(rec))
              const scheduled = scheduledRecordsForRow.length
              const unavailable = postingCityCount(...shownRuns.map(run => run.cities?.filter(place => place.unavailable).map(place => place.city) ?? []))
              const preparingModel = Boolean(job && runningJobs[job.firstKey])
              const pairError = job && templatePairErrors[job.firstKey]
              const count = `${saved}/2 saved`
              const schedulingNow = shownRuns.some(run => run.scheduling)
              const allDone = saved === 2 && scheduled === 2 && !shownRuns.some(run => run.error || run.scheduleError)
              const scheduleHasIssue = shownRuns.some(run => {
                if (run.scheduleError) return true
                const rec = scheduleRecordForRun(run, scannedEntries, scheduledRecords, date, timeZone)
                return Boolean(rec && !isTemplateFullyScheduled(rec))
              })
              const status = pairError ? 'Blocked' :
                schedulingNow ? `Scheduling posts · ${count}` :
                allDone ? `${count} · ${scheduled}/2 scheduled` :
                saved > 0 && scheduled > 0 ? `${count} · ${scheduled}/2 scheduled` :
                saved === 2 && scheduleHasIssue ? `${count} · Schedule needs review` :
                saved === 2 ? count :
                preparingModel && shownRuns.some(run => !run.error && !run.pendingSave && run.savedId === undefined) ? `In progress · ${count}` :
                shownRuns.some(run => run.error) ? `${count} · Needs review` :
                shownRuns.some(run => run.pendingSave) ? `${count} · Awaiting confirmation` :
                preparingModel ? (job && jobStages[job.firstKey] ? jobStages[job.firstKey] : 'Queued') :
                shownRuns.length ? count : 'Not started'
              const working = preparingModel || schedulingNow || shownRuns.some(run => run.key === checkingSave)
              const progressText = (working && job && progress[job.firstKey]) || status
              return <tr role="row" key={JSON.stringify([model.id, city])}>
                <th role="rowheader" scope="row">{model.name}</th>
                <td role="cell" data-label="Scheduled location"><span className="schedule-table-location"><MapPin size={18} strokeWidth={2.5} aria-hidden="true" />{city}</span></td>
                {job && <>{renderTemplateCell(1, first, preparingModel)}{renderTemplateCell(2, second, preparingModel)}<td role="cell" data-label="Progress">
                  {!allDone && progressText !== 'Not started' && <span role="status"
                    title={!working && shownRuns.some(run => run.cities?.length)
                      ? `${postingCityCount(...shownRuns.map(selectedPostingCities))} distinct posting cities` : undefined}>{progressText}</span>}
                  {!working && unavailable > 0 && <p className="schedule-feedback">
                    {unavailable} nearby {unavailable === 1 ? 'town missing' : 'towns missing'} from the picker
                  </p>}
                  {pairError && <p className="notice error schedule-result-error" role="alert">{pairError}</p>}
                  {!preparingModel && <div className="schedule-row-action">
                    <button
                      type="button"
                      className="button secondary small"
                      disabled={allDone || preparingModel || schedulingNow || savingPhotoFolder || Boolean(checkingSave || removingResult)}
                      aria-label={allDone ? `Scheduled for ${model.name} in ${city}` : `${saved === 2 ? 'Schedule posts' : shownRuns.length ? 'Continue' : 'Start automation'} for ${model.name} in ${city}`}
                      onClick={() => void prepareTemplates([job])}
                    >
                      {allDone ? <><CheckCircle2 size={14} aria-hidden="true" />Scheduled</> : saved === 2 ? 'Schedule posts' : shownRuns.length ? 'Continue' : 'Start'}
                    </button>
                  </div>}
                </td></>}
              </tr>
            }))}</tbody>
          </table>
        </div> : <div className="schedule-empty">
          <CalendarDays size={23} aria-hidden="true" />
          <p>{loading || !ready ? 'Loading model schedule…' : feed ? date < feed.from || date > feed.to
            ? `Feed dates run from ${feed.from} to ${feed.to}.` : 'No models scheduled for this date.'
            : settings ? 'No model schedule available for this date.' : 'No model schedule available.'}</p>
        </div>}
        {templateJobs.length > 0 && (() => {
          const isRunComplete = (run: TemplateRun | undefined) => {
            if (!run || run.savedId === undefined || run.error || run.scheduleError) return false
            return isTemplateFullyScheduled(scheduleRecordForRun(run, scannedEntries, scheduledRecords, date, timeZone))
          }
          const pendingJobs = templateJobs.filter(job =>
            !(isRunComplete(templateRuns.find(run => run.key === job.firstKey)) &&
              isRunComplete(templateRuns.find(run => run.key === job.secondKey))),
          )
          const allJobsComplete = pendingJobs.length === 0
          return <div className="schedule-template-action">
            <ModelPhotoPicker disabled={preparingTemplate || anyScheduling} onSavingChange={setSavingPhotoFolder} />
            <button
              className="button primary small"
              disabled={allJobsComplete || startingDaily || preparingTemplate || savingPhotoFolder || Boolean(checkingSave || removingResult) || anyScheduling}
              onClick={() => void prepareTemplates(pendingJobs)}
            >
              {preparingTemplate
                ? (anyScheduling ? 'Preparing, saving, and scheduling in parallel…' : 'Preparing and saving models’ templates…')
                : allJobsComplete
                  ? 'All models’ templates prepared and scheduled'
                  : pendingJobs.length < templateJobs.length
                    ? `Prepare, save, and schedule remaining (${pendingJobs.length} ${pendingJobs.length === 1 ? 'model' : 'models'})`
                    : 'Prepare, save, and schedule all models’ templates'}
            </button>
            {templateError && <p className="notice error" role="alert">{templateError}</p>}
          </div>
        })()}
      </section>
      {/* <section className="panel schedule-window" aria-labelledby="schedule-window-title">
        <div className="schedule-window-content">
          <h2 id="schedule-window-title"><Clock3 size={18} aria-hidden="true" />Posting window</h2>
          <p className="schedule-hours">8:00 AM <span aria-hidden="true">–</span> 8:00 PM</p>
          <p className="schedule-cadence">{modelScheduleTimes.length} slots per model · Every 15 minutes</p>
        </div>
        <details className="schedule-slots">
          <summary>View posting times<ChevronDown size={16} aria-hidden="true" /></summary>
          <ol aria-label="Posting times">{modelScheduleTimes.map(time => <li key={time}><time dateTime={time}>{time}</time></li>)}</ol>
        </details>
      </section> */}
    </div>
    {ready && <div className="schedule-automation-panels">
      <form className="panel" onSubmit={saveRefresh} aria-labelledby="calendar-refresh-title">
        <div className="panel-head"><h2 id="calendar-refresh-title"><Calendar size={27} aria-hidden="true" />Calendar API refresh</h2></div>
        <div className="record utopia-toolbar">
          <div className="utopia-controls">
            <ScheduleTime label="Refresh time" value={refreshTime} onChange={setRefreshTime} />
            <button className="button primary small" disabled={saving}>Save refresh schedule</button>
            {settings && !settings.refreshDisabled && <button className="button secondary small" type="button" disabled={saving} onClick={() => void disableRefresh()}>Turn off</button>}
          </div>
          <div className="utopia-status" role="status">
            {settings && !settings.refreshDisabled && <span>{settings.refreshTime ? `Daily at ${settings.refreshTime} local time` : `Daily at 06:00 (${settings.timezone})`}</span>}
            {result && <span className="schedule-last-refresh">
              {!result.error && <Check size={21} strokeWidth={3} aria-hidden="true" />}
              Last refresh {new Date(result.checkedAt).toLocaleString('en-GB')}{result.error ? ' failed' : ' succeeded'}
            </span>}
          </div>
          {settingsError && <p role="alert" className="notice error">{settingsError}</p>}
        </div>
      </form>
      <form className="panel" aria-labelledby="template-automation-title" onSubmit={event => {
        event.preventDefault()
        void updateDailySchedule(true)
      }}>
        <div className="panel-head"><h2 id="template-automation-title"><Layers size={27} aria-hidden="true" />Automatic template creation and scheduling</h2></div>
        <div className="record utopia-toolbar">
          <div className="utopia-controls">
            <ScheduleTime label="Workflow time" value={dailyTime} onChange={setDailyTime} />
            <button className="button primary small" disabled={!dailyTime || savingDaily}>Save daily workflow</button>
            {dailySchedule && <button type="button" className="button secondary small" disabled={savingDaily} onClick={() => void updateDailySchedule(false)}>Turn off</button>}
          </div>
          <div className="utopia-status" role="status">
            {dailySchedule && <span>Next run {new Date(dailySchedule.nextRunAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>}
            {dailyStatus && <span>Last run {new Date(dailyStatus.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} · {dailyStatus.message}</span>}
          </div>
        </div>
      </form>
    </div>}
  </>
}

function ScheduleTime({ label, value, onChange }: { label: string; value: string; onChange: (time: string) => void }) {
  return <label>{label}
    <span className="schedule-time-field">
      <input required type="time" value={value} onChange={event => onChange(event.target.value)} />
      <ChevronDown size={20} strokeWidth={2.5} aria-hidden="true" />
    </span>
  </label>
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
