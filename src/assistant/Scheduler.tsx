/// <reference types="vite/client" />

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { ArrowUpRight, Calendar, CalendarDays, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clock3, Image as PhotoIcon, Layers, MapPin, Play } from 'lucide-react'
import { clearAllExtensionStorage, errorMessage, hostPermission, storageResetEpoch } from '../data'
import { PhotoPreview } from '../components'
import { modelPhotoFolderStore, type ModelPhotoFolder } from '../media'
import { calendarTemplateKey, fetchCalendarWithTemplates, findCalendarTemplates } from './calendarTemplates'
import type { Job } from './router'
import { scheduleRecordMatchesDate } from './postScheduleModel'
import { command } from './session'
import { readSchedules, requestedTimes, schedulePrefix, type Schedule } from './schedules'
import {
  availablePostingCities, closeSavedTemplateTab, closeTemplateSourceTab, createTemplateProofread, formatPhotoAttachmentStatus, loadAccountTemplates, prepareModelTemplate, readModelTemplateSource, readSavedTemplateCities,
  savedTemplateId, savedTemplateOnTab, savedTemplateUrl, saveModelTemplate, TemplateActionRejected, templateIdsForTitle, templatePageStage,
} from './skipTheGames'
import {
  POST_SCHEDULE_STORAGE_KEY, findScheduleEntryForSavedTemplate, isTemplateFullyScheduled, readPostScheduleState,
  scheduleSavedTemplate, templateRunKey,
  type PostScheduleState, type ScanTemplatesResult, type ScheduledRecord, type TemplateScheduleEntry,
} from './skipTheGamesSchedule'
import { photosForTemplate } from './photoLibrary'
import { attachTemplatePhotos, loadModelPhotos, type ModelPhotos } from './templatePhotos'
import { TemplatePhotoReview, type TemplatePhotoReviewGroup, type TemplatePhotoSelections } from './TemplatePhotoReview'
import { recordTemplateDailyStatus, saveTemplateDailySchedule, takeTemplateDailyRun, templateDailyKey, templateDailyStatusKey, type TemplateDailySchedule, type TemplateDailyStatus } from './templateDailySchedule'
import { formatDriveEstimate, maxCitiesPerTemplate, planTemplatePostingCities, postingCityKey, type PostingCity } from './postingCities'
import { parsePostingCityCatalog } from './postingCityCatalog'
import {
  defaultModelScheduleUrl, defaultModelScheduleZone, modelScheduleAlarm, modelScheduleDate, modelScheduleResultKey, modelScheduleSettingsKey,
  modelsForDate, modelScheduleTimes,
  type ModelScheduleFeed, type ModelScheduleResult, type ModelScheduleSettings,
} from './modelSchedule'

type TemplateRun = { key: string; model: string; city: string; number: 1 | 2; title?: string; message: string; photoBadge?: string; tabId?: number; error?: boolean; openingPattern?: string; savedId?: number; pendingSave?: boolean;
  reused?: boolean; reusedCities?: string[];
  scheduling?: boolean; scheduleError?: string;
  previousIds?: number[]; photoFingerprints?: string[];
  cities?: (PostingCity & { added: boolean; unavailable?: boolean })[];
  copy?: { sourceTitle: string; sourceBody: string; title: string; titleCity: string; body: string } }

const templateSavesKey = 'model-schedule-template-saves'
const legacyHiddenResultsKey = 'model-schedule-hidden-template-results'
const templateWorkLock = 'prepare-scheduled-templates'
const templateOrigins = ['https://skipthegames.com/*', 'https://*.skipthegames.com/*']
type TemplateSave = Pick<TemplateRun, 'key' | 'model' | 'city' | 'number' | 'cities' | 'openingPattern' | 'savedId' | 'photoBadge' | 'photoFingerprints' | 'reused' | 'reusedCities'> & {
  title: string; previousIds: number[]; confirmationTabId?: number; proofreadCacheId?: string; baselineBeforeProofread?: true
}
type TemplateSaves = { date: string; entries: TemplateSave[] }
type HiddenTemplateResults = { date: string; keys: string[] }
type PhotoSlot = { key: string; number: 1 | 2 }

function selectedPostingCities(run: TemplateRun | undefined) {
  return run?.reusedCities ?? run?.cities?.filter(place => place.added).map(place => place.city) ?? (run ? [run.city] : [])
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
  const direct = await savedTemplateOnTab(save.confirmationTabId, save.title, save.previousIds)
  if (direct !== undefined) return direct
  const pages = await loadAccountTemplates(true, { allowEmpty: true, allPages: true }).catch(() => undefined)
  return pages && listedTemplateId(pages, save, date)
}

async function closeConfirmedTemplateTab(save: TemplateSave, justCreated = false) {
  if (save.reused || save.savedId === undefined || save.confirmationTabId === undefined) return
  const closed = await closeSavedTemplateTab(save.confirmationTabId, save.savedId, { proofreadCacheId: save.proofreadCacheId, justCreated })
  if (closed) return { ...save, confirmationTabId: undefined, proofreadCacheId: undefined }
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
    const templates = pending.length ? await loadAccountTemplates(true, { allowEmpty: true, allPages: true })
      .catch(() => loadAccountTemplates().catch(() => [])) : []
    const claimed = new Set(stored.entries.map(save => save.savedId))
    const confirmed = new Map<string, TemplateSave & { savedId: number }>()
    for (const save of pending) {
      const id = listedTemplateId(templates, save, date)
      if (id === undefined || claimed.has(id)) continue
      claimed.add(id)
      confirmed.set(save.key, { ...save, savedId: id })
    }
    const entries = stored.entries.map(save => confirmed.get(save.key) ?? save)
    if (confirmed.size) {
      await chrome.storage.local.set({ [templateSavesKey]: { date, entries } satisfies TemplateSaves })
    }
    const closed = await Promise.all(entries.map(save => closeConfirmedTemplateTab(save)))
    if (closed.some(save => save !== undefined)) {
      await chrome.storage.local.set({ [templateSavesKey]: { date, entries: entries.map((save, index) => closed[index] ?? save) } satisfies TemplateSaves })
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

type TemplateJob = ReturnType<typeof modelTemplateJobs>[number]

function visibleTemplates(first: TemplateRun | undefined, second: TemplateRun | undefined, ids: readonly number[] = []) {
  const unassigned = ids.filter(id => id !== first?.savedId && id !== second?.savedId)
  return [first ? undefined : unassigned[0], second ? undefined : unassigned[first ? 0 : 1]] as const
}

function planTemplatePhotos(job: TemplateJob, slots: PhotoSlot[], library: ModelPhotos, preferred: TemplatePhotoSelections,
  runs: ReadonlyMap<string, TemplateRun>): TemplatePhotoReviewGroup {
  const fingerprints = (key: string) => preferred.get(key)?.flatMap(photo => photo.fingerprints) ?? runs.get(key)?.photoFingerprints
  let first = fingerprints(job.firstKey)
  const second = fingerprints(job.secondKey)
  return { model: job.model.name, city: job.city, slots: slots.map(slot => {
    const previous = runs.get(slot.key)?.photoFingerprints
    const other = slot.number === 1 ? second : first
    const restored = previous?.length ? photosForTemplate(library.photos, slot.number, other, previous) : undefined
    const photos = preferred.get(slot.key) ?? (restored?.length ? restored : photosForTemplate(library.photos, slot.number, other))
    if (slot.number === 1) first = photos.flatMap(photo => photo.fingerprints)
    return { ...slot, photos, libraryError: library.libraryError }
  }) }
}

export function ModelSchedulePreview({ onNotify, active = true, photoFolderUpdate, savingPhotoFolder = false }: {
  onNotify?: (message: string, error?: boolean) => void
  active?: boolean
  photoFolderUpdate?: ModelPhotoFolder
  savingPhotoFolder?: boolean
} = {}) {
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
  const preparingTemplate = Object.keys(runningJobs).length > 0
  const [photoFolder, setPhotoFolder] = useState<ModelPhotoFolder | null>()
  const [photoCatalogs, setPhotoCatalogs] = useState(() => new Map<string, ModelPhotos>())
  const [photoEdits, setPhotoEdits] = useState<TemplatePhotoSelections>(() => new Map())
  const [photoReview, setPhotoReview] = useState<TemplatePhotoReviewGroup>()
  const lastPhotoSelections = useRef<TemplatePhotoSelections>(new Map())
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
  const templateJobs = useMemo(() => date === today && feed ? modelTemplateJobs(modelsForDate(feed, date), date) : [], [date, today, feed])
  const runsByKey = useMemo(() => new Map(templateRuns.map(run => [run.key, run])), [templateRuns])
  const jobsNeedingPhotos = useMemo(() => templateJobs.flatMap(job => {
    const first = runsByKey.get(job.firstKey)
    const second = runsByKey.get(job.secondKey)
    const matches = visibleTemplates(first, second, result?.templateIds?.[calendarTemplateKey(job.model.id, job.city)])
    const slots: PhotoSlot[] = []
    if (first?.savedId === undefined && !first?.pendingSave && matches[0] === undefined) slots.push({ key: job.firstKey, number: 1 })
    if (second?.savedId === undefined && !second?.pendingSave && matches[1] === undefined) slots.push({ key: job.secondKey, number: 2 })
    return slots.length ? [{ job, slots }] : []
  }), [templateJobs, runsByKey, result?.templateIds])
  const libraryRequests = useMemo(() => new Map<string, Promise<ModelPhotos>>(), [photoFolder])
  const readLibrary = useCallback((job: TemplateJob) => {
    const current = libraryRequests.get(job.firstKey)
    if (current) return current
    const request = loadModelPhotos(job.model.name, photoFolder ?? undefined)
    libraryRequests.set(job.firstKey, request)
    return request
  }, [libraryRequests, photoFolder])
  const preferredPhotos = new Map([...lastPhotoSelections.current, ...photoEdits])
  const photoGroups = new Map(jobsNeedingPhotos.flatMap(({ job, slots }) => {
    const library = photoCatalogs.get(job.firstKey)
    return library ? [[job.firstKey, planTemplatePhotos(job, slots, library, preferredPhotos, runsByKey)] as const] : []
  }))

  useEffect(() => {
    if (photoFolderUpdate) {
      setPhotoFolder(photoFolderUpdate)
      setPhotoCatalogs(new Map())
      setPhotoEdits(new Map())
      lastPhotoSelections.current.clear()
      return
    }
    let mounted = true
    void modelPhotoFolderStore.read().then(folder => {
      if (mounted) setPhotoFolder(folder ?? null)
    }).catch(() => { if (mounted) setPhotoFolder(null) })
    return () => { mounted = false }
  }, [photoFolderUpdate])

  useEffect(() => {
    if (!active || !ready || photoFolder === undefined || preparingTemplate) return
    let mounted = true
    for (const { job } of jobsNeedingPhotos) {
      void readLibrary(job).then(library => {
        if (!mounted) return
        setPhotoCatalogs(previous => previous.get(job.firstKey) === library ? previous : new Map(previous).set(job.firstKey, library))
      })
    }
    return () => { mounted = false }
  }, [active, ready, photoFolder, preparingTemplate, jobsNeedingPhotos, readLibrary])

  useEffect(() => {
    const message = error || result?.error || ''
    setVisibleScheduleError(message)
    if (!message) return
    const timer = window.setTimeout(() => setVisibleScheduleError(''), 5000)
    return () => window.clearTimeout(timer)
  }, [error, result])

  useEffect(() => { if (!active) setPhotoReview(undefined) }, [active])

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
    if (!candidateJobs.length || startingPrepareRef.current || runningJobsRef.current.size || savingPhotoFolder || checkingSave || removingResult) return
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
    const chosenPhotos = new Map(preferredPhotos)
    for (const group of photoGroups.values()) for (const slot of group.slots) {
      if (slot.photos.length) chosenPhotos.set(slot.key, slot.photos)
    }
    const update = (entry: TemplateRun) => setTemplateRuns(previous => {
      const index = previous.findIndex(item => item.key === entry.key)
      return index < 0 ? [...previous, entry].sort((left, right) => (order.get(left.key) ?? 0) - (order.get(right.key) ?? 0)) :
        previous.map(item => item.key === entry.key ? entry : item)
    })
    async function run(lock: Lock | null) {
      if (!lock) throw new Error('Template work is already running in another tab.')
      const permissions = { origins: templateOrigins }
      if (!await chrome.permissions.contains(permissions) && (workflow.scheduled || !await chrome.permissions.request(permissions))) {
        throw new Error('Chrome needs access to Skipthegames to prepare templates.')
      }
      setStages(runKeys, 'Loading Skipthegames templates…')
      reportProgress(runKeys, 'Loading existing templates from Skipthegames…')
      const keys = new Set(jobsToRun.flatMap(job => [job.firstKey, job.secondKey]))
      const storage = await chrome.storage.local.get([templateSavesKey, legacyHiddenResultsKey])
      const stored = storage[templateSavesKey] as TemplateSaves | undefined
      const legacy = storage[legacyHiddenResultsKey] as HiddenTemplateResults | undefined
      const hidden = new Set(legacy?.date === date ? legacy.keys : [])
      const saves = new Map((stored?.date === date ? stored.entries : []).filter(save => keys.has(save.key)).map(save => [save.key, save]))
      const allSavedIds = new Set((stored?.date === date ? stored.entries : []).flatMap(save => save.savedId === undefined ? [] : [save.savedId]))
      const templates = await loadAccountTemplates(true, { allowEmpty: true, allPages: true })
      const listed = new Map(templates.map(item => [item.id, item]))
      async function writeSave(key: string, save?: TemplateSave) {
        await navigator.locks.request(templateSavesKey, async () => {
          const current = (await chrome.storage.local.get(templateSavesKey))[templateSavesKey] as TemplateSaves | undefined
          const base = current?.date === date ? current.entries : []
          const entries = base.filter(entry => entry.key !== key)
          if (save) entries.push(save)
          await chrome.storage.local.set({ [templateSavesKey]: { date, entries } satisfies TemplateSaves })
          if (save) {
            saves.set(key, save)
            if (save.savedId !== undefined) lastPhotoSelections.current.delete(key)
          } else saves.delete(key)
        })
      }
      const kept = new Map<string, TemplateRun>()
      const editable = new Set<string>()
      for (const save of [...saves.values()]) {
        if (!keys.has(save.key)) continue
        const run = templateRuns.find(run => run.key === save.key)
        const id = save.savedId ?? listedTemplateId(templates, save, date) ??
          await savedTemplateOnTab(save.confirmationTabId ?? run?.tabId, save.title, save.previousIds)
        if (hidden.has(save.key) && (id === undefined || !listed.has(id))) {
          await writeSave(save.key)
          continue
        }
        const confirmed = { ...save, savedId: id, confirmationTabId: save.confirmationTabId ?? run?.tabId }
        if (id !== undefined) {
          if (save.savedId === undefined) await writeSave(save.key, confirmed)
          const closed = await closeConfirmedTemplateTab(confirmed)
          if (closed) await writeSave(save.key, closed)
        }
        kept.set(save.key, templateSaveResult(saves.get(save.key) ?? confirmed, run))
      }
      for (const run of templateRuns) {
        if (!keys.has(run.key) || hidden.has(run.key) || kept.has(run.key) || run.tabId === undefined) continue
        const tab = await chrome.tabs.get(run.tabId).catch(() => undefined)
        const stage = templatePageStage(tab?.url)
        if (stage) kept.set(run.key, run)
        if (stage === 'draft') editable.add(run.key)
      }
      if (legacy?.date === date) {
        const remaining = legacy.keys.filter(key => !keys.has(key))
        if (remaining.length) await chrome.storage.local.set({ [legacyHiddenResultsKey]: { date, keys: remaining } })
        else await chrome.storage.local.remove(legacyHiddenResultsKey)
      } else if (legacy && legacy.date !== date) await chrome.storage.local.remove(legacyHiddenResultsKey)
      setTemplateRuns(previous => [...previous.filter(run => !keys.has(run.key)), ...kept.values()]
        .sort((left, right) => (order.get(left.key) ?? 0) - (order.get(right.key) ?? 0)))
      const savedIds = new Set([...allSavedIds, ...[...saves.values()].flatMap(save => save.savedId === undefined ? [] : [save.savedId])])
      const plans = jobsToRun.map(job => {
        const matches = findCalendarTemplates(templates, job.model.name, job.city)
        const reused: TemplateSave[] = []
        const newSlots: { key: string; number: 1 | 2 }[] = []
        for (const [key, number] of [[job.firstKey, 1], [job.secondKey, 2]] as const) {
          if (saves.has(key)) continue
          const match = matches.find(template => !savedIds.has(template.id))
          if (!match) {
            newSlots.push({ key, number })
            continue
          }
          savedIds.add(match.id)
          reused.push({ key, number, model: job.model.name, city: job.city, title: match.title,
            savedId: match.id, previousIds: [], reused: true })
        }
        return { job, reused, newSlots }
      })

      const [cityMappings, cityList, coordinates] = await Promise.all([
        import('../../JSON/cities-by-location-template.json?raw'),
        import('../../JSON/skipthegames-cities.json?raw'),
        import('../../JSON/skipthegames-city-coordinates.json?raw'),
      ])
      const catalog = parsePostingCityCatalog(cityMappings.default, cityList.default, coordinates.default)
      const cityPlans = new Map<string, ReturnType<typeof planTemplatePostingCities>>()
      const earlierOpenings = new Map([...kept.values()].flatMap(run => run.openingPattern ? [[run.key, run.openingPattern] as const] : []))
      function planCities(city: string, exclude: string[], limit: number, minimum: number, category?: string) {
        const key = JSON.stringify([city, exclude, limit, minimum, category])
        const saved = cityPlans.get(key)
        if (saved) return saved
        const plan = planTemplatePostingCities(city, timeZone, catalog, exclude, limit,
          cities => availablePostingCities(cities, category), { minimum, requirePrimary: true }).catch(reason => {
          cityPlans.delete(key)
          throw reason
        })
        cityPlans.set(key, plan)
        return plan
      }
        async function preparePair(job: TemplateJob, photosByKey: TemplatePhotoSelections, readSource: () => ReturnType<typeof readModelTemplateSource>) {
          function readPhotoSet(key: string) {
            const photos = photosByKey.get(key)
            if (!photos?.length) throw new Error('Could not find the selected template photos.')
            return { photos, candidateCount: photos.length, requireAll: true }
          }
          const pairEarlierOpenings = () => [...earlierOpenings].flatMap(([key, opening]) =>
            key === job.firstKey || key === job.secondKey ? [] : [opening])
          async function prepare(
            entry: Pick<TemplateRun, 'key' | 'model' | 'city' | 'number'>,
            geography: { cities: PostingCity[]; note?: string },
            unavailable: PostingCity[] = [],
          ) {
            update({ ...entry, message: 'Selecting photos from Model pics…' })
            reportTemplateProgress(entry, 'Selecting model photos…')
            try {
              if (!geography.cities.length) throw new Error(geography.note ?? 'No posting locations were found.')
              const selection = readPhotoSet(entry.key)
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
              lastPhotoSelections.current.set(run.key, selection.photos)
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
          await Promise.all([job.firstKey, job.secondKey].map(async key => {
            const run = kept.get(key)
            if (run?.tabId === undefined || !editable.has(key)) return
            update({ ...run, error: false, message: 'Uploading model photos to draft…' })
            reportTemplateProgress(run, 'Uploading model photos to the existing draft…')
            try {
              const reference = await readSource()
              const selection = readPhotoSet(run.key)
              const attached = await attachTemplatePhotos(run.tabId, selection.photos)
              const photoBadge = formatPhotoAttachmentStatus(reference.name, selection, attached).trim()
              const failed = Boolean(selection.photos.length && (attached.attached === 0 || attached.attachFailed > 0 ||
                (selection.requireAll && attached.attached !== selection.photos.length)))
              const updated = {
                ...run,
                error: failed,
                photoBadge,
                message: photoBadge,
                photoFingerprints: selection.photos.flatMap(photo => photo.fingerprints),
              }
              lastPhotoSelections.current.set(key, selection.photos)
              kept.set(key, updated)
              update(updated)
            } catch (reason) {
              const failedRun = { ...run, error: true, message: 'Could not attach photos. ' + errorMessage(reason) }
              kept.set(key, failedRun)
              update(failedRun)
            }
          }))
          const existingFirst = kept.get(job.firstKey)
          const existingSecond = kept.get(job.secondKey)
          if (existingFirst && existingSecond) return
          const scheduledKey = postingCityKey(job.city)
          const existing = existingFirst ?? existingSecond
          const existingCities = selectedPostingCities(existing).map(postingCityKey)
          const exclude = [...new Set([...job.model.locations.map(postingCityKey), ...existingCities])]
            .filter(city => city !== scheduledKey).sort()
          const limit = existing ? maxCitiesPerTemplate : 2 * maxCitiesPerTemplate - 1
          const minimum = existingCities.some(city => city !== scheduledKey) ? 1 : 2
          setStages([job.firstKey], 'Finding posting cities & reading source…')
          reportProgress([job.firstKey], `Finding posting cities for ${job.city} and reading the source template…`)
          const reference = await readSource()
          setStages([job.firstKey], 'Checking Skipthegames posting cities…')
          const plan = await planCities(job.city, exclude, limit, minimum, reference.draft.category)
          setStages([job.firstKey], undefined)
          const [primary, ...nearby] = plan.cities
          const splitAt = existingFirst ? 0 : existingSecond ? nearby.length : Math.ceil(nearby.length / 2)
          await Promise.all([
            existingFirst ?? prepare({ ...entry, key: job.firstKey, number: 1 }, { cities: [primary, ...nearby.slice(0, splitAt)] }, plan.unavailable),
            existingSecond ?? prepare({ ...entry, key: job.secondKey, number: 2 }, { cities: [primary, ...nearby.slice(splitAt)] }, existingFirst ? plan.unavailable : undefined),
          ])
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
            try {
              await saveModelTemplate(tabId, copy.title, async () => {
                const { url } = await chrome.tabs.get(tabId)
                if (url && templatePageStage(url) === 'proofread') save.proofreadCacheId = new URL(url).searchParams.get('cache_id') ?? undefined
                await writeSave(key, save)
              })
            }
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
              const closed = await closeConfirmedTemplateTab(confirmed, true)
              if (closed) await writeSave(key, closed)
              reportTemplateProgress(run, closed ? 'Template saved. Creation tab closed.' : 'Template saved.')
              const savedRun = templateSaveResult(closed ?? confirmed, run)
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
            const recorded = saves.get(key)
            const fallback = recorded ? templateSaveResult(recorded, run) : { ...run, error: true, message: errorMessage(reason) }
            reportTemplateProgress(run, fallback.message)
            kept.set(key, fallback)
            update(fallback)
            return fallback
          }
        }
        async function processPair({ job, reused, newSlots }: typeof plans[number]) {
          const photosByKey: TemplatePhotoSelections = new Map()
          if (newSlots.length) {
            const group = planTemplatePhotos(job, newSlots, await readLibrary(job), chosenPhotos, kept)
            for (const slot of group.slots) {
              if (!slot.photos.length) throw new Error(slot.libraryError ?? `No photos were available for Template ${slot.number} for ${job.model.name}.`)
              photosByKey.set(slot.key, slot.photos)
            }
          }
          for (const save of reused) {
            await writeSave(save.key, save)
            const run = templateSaveResult(save)
            kept.set(save.key, run)
            update(run)
            reportTemplateProgress(run, run.message)
          }
          const otherKey = newSlots[0]?.number === 1 ? job.secondKey : job.firstKey
          const otherSave = newSlots.length === 1 ? saves.get(otherKey) : undefined
          const primary = postingCityKey(job.city)
          if (otherSave?.savedId !== undefined) {
            reportProgress([job.firstKey], 'Checking the existing template’s posting cities…')
            const template = listed.get(otherSave.savedId)
            const cities = template && await readSavedTemplateCities(template).catch(() => undefined)
            if (!cities) throw new Error(`Could not verify the posting cities for Template ${otherSave.number}. Open it on Skipthegames and retry.`)
            const verified = { ...otherSave, reusedCities: cities }
            await writeSave(otherKey, verified)
            const run = templateSaveResult(verified, kept.get(otherKey))
            kept.set(otherKey, run)
            update(run)
          }
          for (const { key, number } of newSlots) {
            const run = kept.get(key)
            const selected = photosByKey.get(key)
            if (run?.tabId === undefined || !selected) continue
            const original = run.photoFingerprints ?? []
            const replacement = selected.flatMap(photo => photo.fingerprints)
            const samePhotos = original.length === replacement.length && original.every((value, index) => value === replacement[index])
            const cities = selectedPostingCities(run).map(postingCityKey)
            const sibling = kept.get(number === 1 ? job.secondKey : job.firstKey)
            const siblingCities = selectedPostingCities(sibling).map(postingCityKey)
            const sharedNearby = cities.some(city => city !== primary && siblingCities.includes(city))
            const primaryOnlyPair = cities.length === 1 && siblingCities.length === 1 && siblingCities[0] === primary
            if (samePhotos && run.cities?.length && cities.includes(primary) && !sharedNearby && !primaryOnlyPair) continue
            const tab = await chrome.tabs.get(run.tabId).catch(() => undefined)
            const url = tab?.pendingUrl || tab?.url
            if (url && templatePageStage(url)) await closeTemplateSourceTab(run.tabId, url)
            kept.delete(key)
            editable.delete(key)
            earlierOpenings.delete(key)
          }
          let source: ReturnType<typeof readModelTemplateSource> | undefined
          const readSource = () => (source ??= readModelTemplateSource(templates, job.model, job.city, savedIds))
          try {
            if (newSlots.length) await preparePair(job, photosByKey, readSource)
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
            const [firstCities, secondCities] = pair.map(run => selectedPostingCities(run).map(postingCityKey))
            if (firstCities.some(city => city !== primary && secondCities.includes(city))) {
              throw new Error('A nearby posting city is already used by the other template.')
            }
            if (firstCities.length === 1 && secondCities.length === 1 && firstCities[0] === primary && secondCities[0] === primary) {
              throw new Error('At least one nearby posting city is needed to create two different templates.')
            }
            for (const run of drafts) {
              const assigned = selectedPostingCities(run).map(postingCityKey)
              if (!assigned.includes(primary)) throw new Error(`Template ${run.number} needs ${job.city} as a posting city.`)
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
      await Promise.allSettled(plans.map(async plan => {
        const { job } = plan
        try {
          await processPair(plan)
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
    }
    try {
      await navigator.locks.request(templateWorkLock, { ifAvailable: true }, run)
    } catch (reason) {
      reportProgress(runKeys, errorMessage(reason))
      setTemplateError(errorMessage(reason))
      if (workflow.scheduled) throw reason
    } finally {
      setStages(runKeys, undefined)
      for (const key of runKeys) runningJobsRef.current.delete(key)
      setRunningJobs(previous => {
        const next = { ...previous }
        for (const key of runKeys) delete next[key]
        return next
      })
    }
  }

  function openTemplate(savedId?: number, tabId?: number) {
    const opened = savedId !== undefined ? chrome.tabs.create({ url: savedTemplateUrl(savedId) }) :
      tabId !== undefined ? chrome.tabs.update(tabId, { active: true }) : undefined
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
        const confirmation = { ...save, confirmationTabId: save.confirmationTabId ?? run.tabId }
        const savedId = save.savedId ?? await confirmTemplateSave(confirmation, date, 2)
        const checked = { ...confirmation, savedId }
        const persist = async (entry: TemplateSave) => {
          const entries = stored.entries.map(previous => previous.key === entry.key ? entry : previous)
          await chrome.storage.local.set({ [templateSavesKey]: { date, entries } satisfies TemplateSaves })
        }
        if (savedId !== undefined && save.savedId === undefined) await persist(checked)
        const closed = await closeConfirmedTemplateTab(checked)
        if (closed) await persist(closed)
        const result = templateSaveResult(closed ?? checked, run)
        setTemplateRuns(previous => previous.map(entry => entry.key === run.key ? result : entry))
        if (result.savedId !== undefined) {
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
      if (saves?.entries.some(save => save.savedId === undefined || save.confirmationTabId !== undefined)) {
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
    }).catch(reason => { if (mounted) setSettingsError(errorMessage(reason)) })
    return () => { mounted = false; chrome.storage.onChanged.removeListener(change) }
  }, [])

  useEffect(() => {
    if (!active || !ready || !globalThis.chrome?.runtime) return
    let mounted = true
    setLoading(true)
    void chrome.runtime.sendMessage({ channel: 'model-schedule' }).then(response => {
      if (!response?.ok) throw new Error(response?.error || 'Could not refresh today’s schedule.')
    }).catch(reason => { if (mounted) setError(errorMessage(reason)) }).finally(() => {
      if (mounted) setLoading(false)
    })
    return () => { mounted = false }
  }, [active, ready])

  const runDailyRef = useRef<() => Promise<void>>(async () => {})
  runDailyRef.current = async () => {
    if (!await takeTemplateDailyRun()) return
    setStartingDaily(true)
    try {
      const connection = settings ?? { url: defaultModelScheduleUrl, timezone: defaultModelScheduleZone }
      const fresh = await navigator.locks.request(modelScheduleAlarm, async () => {
        const refresh = await fetchCalendarWithTemplates(connection)
        await chrome.storage.local.set({ [modelScheduleResultKey]: refresh })
        return refresh.feed
      })
      const workflowDate = modelScheduleDate(fresh.timezone)
      const jobs = modelTemplateJobs(modelsForDate(fresh, workflowDate), workflowDate)
      setSelectedDate('')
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
      await navigator.locks.request(modelScheduleAlarm, async () => {
        const refresh = await fetchCalendarWithTemplates(next)
        await chrome.storage.local.set({ [modelScheduleSettingsKey]: next, [modelScheduleResultKey]: refresh })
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

  function renderTemplateCell(number: 1 | 2, model: string, city: string, run: TemplateRun | undefined, rowPreparing: boolean,
    matchingId: number | undefined, planned: TemplatePhotoReviewGroup['slots'][number] | undefined, showPostingCities: boolean) {
    const savedId = run ? run.savedId : matchingId
    if (!run && savedId === undefined && !planned) return <td role="cell" data-label={`Template ${number}`} className="schedule-empty-template">
      <span className="schedule-template-placeholder">—</span>
    </td>
    const reused = run ? run.reused : true
    const postingCities = showPostingCities && reused && savedId !== undefined
      ? run?.reusedCities ?? result?.templateCities?.[savedId] ?? [] : undefined
    const cityCount = selectedPostingCities(run).length
    const scheduleRecord = scheduleRecordForRun(run, scannedEntries, scheduledRecords, date, timeZone)
    const fullyScheduled = isTemplateFullyScheduled(scheduleRecord)
    const busy = rowPreparing || Boolean(checkingSave || removingResult || (run && schedulingKeys[run.key]))
    const details = [run?.cities?.length ? `${cityCount} posting ${cityCount === 1 ? 'city' : 'cities'}` : '', run?.photoBadge].filter(Boolean).join(' · ')
    return <td role="cell" data-label={`Template ${number}`} className="schedule-template-result" title={details || undefined}>
      {(run || savedId !== undefined) && <div className={`schedule-template-result-head${savedId !== undefined ? ' schedule-template-saved' : ''}${reused ? ' schedule-template-reused' : ''}`}>
        {savedId !== undefined && reused && <span className="template-reused-badge" data-tooltip="Reused existing template" aria-label="Reused existing template" tabIndex={0}>R</span>}
        {run?.tabId !== undefined || savedId !== undefined ?
          <button type="button" className="schedule-template-open" aria-label={`Open Template ${number} for ${model} in ${city}`} onClick={() => openTemplate(savedId, run?.tabId)}>
            <span>{city}</span><ArrowUpRight size={15} aria-hidden="true" />
          </button> : <strong>{city}</strong>}
        {savedId !== undefined && !reused && !fullyScheduled && <span className="schedule-template-saved-label">Saved</span>}
      </div>}
      {postingCities && <p className="schedule-template-cities">
        {postingCities.length ? <><strong>Posting cities</strong>{' '}{postingCities.join(', ')}</> :
          loading ? 'Checking posting cities…' : 'Posting cities unavailable'}
      </p>}
      {planned && (planned.photos.length ? <div className="schedule-photo-tray">
        <div className="schedule-photo-tray-label"><PhotoIcon size={14} aria-hidden="true" />
          {planned.photos.length} {planned.photos.length === 1 ? 'photo' : 'photos'}</div>
        <ul className="schedule-photo-previews" aria-label={`Photos for Template ${number} for ${model} in ${city}`}>
          {planned.photos.map(photo => <li key={photo.fingerprints[0]} title={photo.name}>
            <PhotoPreview photo={photo.blob} name={photo.name} lazy />
          </li>)}
        </ul>
      </div> : <p className="schedule-photo-empty">{planned.libraryError ?? 'No photos selected.'}</p>)}
      {run && <div className="schedule-template-result-actions">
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
      </div>}
      {run?.error && <p className="notice error schedule-result-error" role="alert">{run.message}</p>}
      {run?.scheduleError && <p className="notice error schedule-result-error" role="alert">{run.scheduleError}</p>}
    </td>
  }

  return <>
    {photoReview && <TemplatePhotoReview groups={[photoReview]} folder={photoFolder ?? undefined} finish={selections => {
      if (selections) setPhotoEdits(previous => new Map([...previous, ...selections]))
      setPhotoReview(undefined)
    }} />}
    <header className="schedules-heading">
      <p><time dateTime={date}>{displayDate}</time><span aria-hidden="true">•</span>{timeZone.replaceAll('_', ' ')}</p>
      <div className="schedule-date-controls" role="group" aria-label="Schedule date">
        <button type="button" className="button secondary small" disabled={clearingStorage || preparingTemplate}
          onClick={() => void clearAllStorage()}>{clearingStorage ? 'Resetting…' : 'Reset'}</button>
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
    {loading && !feed && <p className="schedule-feedback" role="status">Refreshing model schedules…</p>}
    {visibleScheduleError && <p className="notice error" role="alert">{visibleScheduleError}</p>}
    <div className="schedule-overview">
      <section className="panel schedule-models manual-run" aria-labelledby="schedule-models-title">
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
        {result?.templateLookupError === 'sign-in' && <p className="notice" role="status">
          <a className="link-button" href="https://skipthegames.com/account/all_templates" target="_blank" rel="noopener noreferrer">Sign in to Skip the Games</a> before the next calendar refresh.
        </p>}
        {result?.templateLookupError === 'unavailable' && <p className="notice" role="status">Could not check the saved templates from Skip the Games.</p>}
        {models.length > 0 ? <div className="schedule-table model-results-table">
          <table role="table" className={date === today ? 'schedule-table-with-progress' : undefined}>
            <thead role="rowgroup"><tr role="row"><th scope="col">Model</th><th scope="col">Scheduled location</th>
              <th scope="col">Template 1</th><th scope="col">Template 2</th>{date === today && <th scope="col">Progress</th>}
            </tr></thead>
            <tbody role="rowgroup">{models.flatMap(model => model.locations.map(city => {
              const locationSlash = city.indexOf('/')
              const job = templateJobs.find(job => job.model.id === model.id && job.city === city)
              const first = templateRuns.find(run => run.key === job?.firstKey)
              const second = templateRuns.find(run => run.key === job?.secondKey)
              const shownRuns = [first, second].filter(run => run !== undefined)
              const matches = visibleTemplates(first, second, result?.templateIds?.[calendarTemplateKey(model.id, city)])
              const showPostingCities = [first?.savedId ?? matches[0], second?.savedId ?? matches[1]].filter(id => id !== undefined).length === 1
              const photos = job ? photoGroups.get(job.firstKey) : undefined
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
                <td role="cell" data-label="Scheduled location"><span className="schedule-table-location">
                  <MapPin size={18} strokeWidth={2.5} aria-hidden="true" />
                  <span>{locationSlash < 0 ? city : <>{city.slice(0, locationSlash + 1)}<wbr />{city.slice(locationSlash + 1)}</>}</span>
                </span></td>
                {renderTemplateCell(1, model.name, city, first, preparingModel, matches[0], photos?.slots.find(slot => slot.number === 1), showPostingCities)}
                {renderTemplateCell(2, model.name, city, second, preparingModel, matches[1], photos?.slots.find(slot => slot.number === 2), showPostingCities)}
                {job && <td role="cell" data-label="Progress" className="schedule-workflow-cell">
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
                      className={`button small schedule-start-button ${allDone ? 'secondary' : 'primary'}`}
                      disabled={allDone || preparingTemplate || schedulingNow || savingPhotoFolder || Boolean(checkingSave || removingResult)}
                      aria-label={allDone ? `Scheduled for ${model.name} in ${city}` : `${saved === 2 ? 'Schedule posts' : shownRuns.length ? 'Continue' : 'Start automation'} for ${model.name} in ${city}`}
                      onClick={() => void prepareTemplates([job])}
                    >
                      {allDone ? <CheckCircle2 size={15} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                      {allDone ? 'Scheduled' : saved === 2 ? 'Schedule posts' : shownRuns.length ? 'Continue' : 'Start'}
                    </button>
                    {photos && <button type="button" className="button secondary small schedule-edit-photos" disabled={preparingTemplate || savingPhotoFolder || anyScheduling || startingDaily}
                      aria-label={`Edit photos for ${model.name} in ${city}`} onClick={() => setPhotoReview(photos)}>
                      <PhotoIcon size={15} aria-hidden="true" />Edit photos
                    </button>}
                  </div>}
                </td>}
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
            <button
              className="button primary small schedule-run-batch"
              disabled={allJobsComplete || startingDaily || preparingTemplate || savingPhotoFolder || Boolean(checkingSave || removingResult) || anyScheduling}
              onClick={() => void prepareTemplates(pendingJobs)}
              title="Prepare, save, and schedule the pending models’ templates"
            >
              <Layers size={17} aria-hidden="true" />
              {preparingTemplate
                ? (anyScheduling ? 'Scheduling models…' : 'Preparing models…')
                : allJobsComplete
                  ? 'All models scheduled'
                  : pendingJobs.length < templateJobs.length
                    ? `Schedule remaining (${pendingJobs.length})`
                    : 'Schedule all models'}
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
