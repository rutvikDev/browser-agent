import { useEffect, useRef, useState, type FormEvent } from 'react'
import { publishExecutionStatus, type ExecutionPhase } from './executionStatus'
import { closeManagedTab, closeManagedTabs, registerManagedTab } from './managedTabs'
import { CalendarDays, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clock3, Database, MapPin } from 'lucide-react'
import { clearAllExtensionStorage, errorMessage, hostPermission, storageResetEpoch } from '../data'
import { modelPhotoFolderStore } from '../media'
import type { Job } from './router'
import { command } from './session'
import { readSchedules, requestedTimes, schedulePrefix, type Schedule } from './schedules'
import {
  availablePostingCities, createTemplateProofread, formatPhotoAttachmentStatus, loadAccountTemplates, prepareModelTemplate, readModelTemplateSource,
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
import {
  comparePostingCities, formatDriveEstimate, isPreferredPostingCity, maxCitiesPerTemplate, postingCityKey, resolvePickerPostingCities,
  resolvePostingCities, splitPostingCities, targetNearbyPostingCities, type PostingCity,
} from './postingCities'
import { sanitizePostingTitle } from './postingTitle'
import {
  defaultModelScheduleUrl, defaultModelScheduleZone, fetchModelSchedule, modelScheduleDate, modelScheduleResultKey, modelScheduleSettingsKey,
  modelsForDate, modelScheduleTimes, parseModelScheduleFeed,
  type ModelScheduleFeed, type ModelScheduleResult, type ModelScheduleSettings,
} from './modelSchedule'

import {
  LEGACY_HIDDEN_RESULTS_STORAGE_KEY,
  TEMPLATE_SAVES_STORAGE_KEY,
  TEMPLATE_WORK_LOCK,
  findExistingSavedTemplate,
  findMatchingAccountTemplate,
  readTemplateSaves,
  templatePairLockName,
  updateTemplateSaves,
  withSerializedLock,
  writeTemplateSave,
  type StoredTemplateSave,
  type StoredTemplateSaves,
} from './templateRegistry'

type TemplateRun = { key: string; model: string; city: string; number: 1 | 2; title?: string; message: string; photoBadge?: string; tabId?: number; error?: boolean; openingPattern?: string; savedId?: number; pendingSave?: boolean;
  scheduling?: boolean; scheduleError?: string; scheduleTabId?: number;
  previousIds?: number[]; photoFingerprints?: string[];
  cities?: (PostingCity & { added: boolean; unavailable?: boolean })[];
  copy?: { sourceTitle: string; sourceBody: string; title: string; body: string } }

const templateSavesKey = TEMPLATE_SAVES_STORAGE_KEY
const legacyHiddenResultsKey = LEGACY_HIDDEN_RESULTS_STORAGE_KEY
const templateWorkLock = TEMPLATE_WORK_LOCK
type TemplateSave = StoredTemplateSave
type TemplateSaves = StoredTemplateSaves
type HiddenTemplateResults = { date: string; keys: string[] }

function selectedPostingCities(run: TemplateRun | undefined) {
  return run?.cities?.filter(place => place.added).map(place => place.city) ?? (run ? [run.city] : [])
}

function postingCityCount(...groups: string[][]) {
  return new Set(groups.flat().map(postingCityKey)).size
}

function templateSaveResult(save: TemplateSave, run?: TemplateRun): TemplateRun {
  const title = sanitizePostingTitle(save.title)
  if (save.savedId === undefined) return { ...run, ...save, title, error: false, pendingSave: true,
    message: 'Awaiting save confirmation from Skipthegames.' }
  const message = run?.savedId !== undefined ? run.message :
    'Save confirmed by Skipthegames.' + (run && !run.error && !run.pendingSave ? ' ' + run.message : '')
  return { ...run, ...save, title, error: false, pendingSave: false, message }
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
    const confirmed = new Map<string, TemplateSave>()
    for (const save of pending) {
      const id = listedTemplateId(templates, save, date)
      if (id === undefined || claimed.has(id)) continue
      claimed.add(id)
      confirmed.set(save.key, { ...save, savedId: id })
    }
    if (confirmed.size) {
      await updateTemplateSaves(date, entries => entries.map(save => confirmed.get(save.key) ?? save))
      for (const save of confirmed.values()) {
        if (save.confirmationTabId !== undefined) {
          void closeManagedTab(save.key, save.confirmationTabId, { origin: 'https://skipthegames.com' })
        }
      }
    }
    return [...confirmed.values()]
  })
}

function scheduleRecordForRun(
  run: TemplateRun | undefined,
  entries: TemplateScheduleEntry[],
  records: Record<string, ScheduledRecord>,
  date: string,
): ScheduledRecord | undefined {
  if (!run || run.savedId === undefined) return undefined
  const direct = records[`id:${run.savedId}`]
  if (direct) return direct
  const title = run.title ?? run.copy?.title ?? ''
  if (!title) return undefined
  const matched = findScheduleEntryForSavedTemplate(entries, { savedId: run.savedId, title, date })
  if (matched) return records[templateRunKey(matched)]
  return records[`title:${title.trim().toLowerCase()}|${date}`]
}

export function ModelSchedulePreview({ onNotify }: { onNotify?: (message: string, error?: boolean) => void } = {}) {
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
  const [runningJobs, setRunningJobs] = useState<Record<string, true>>({})
  const [jobStages, setJobStages] = useState<Record<string, string>>({})
  const runningJobsRef = useRef(new Set<string>())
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
  const displayDate = new Intl.DateTimeFormat(undefined, {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(date + 'T00:00:00Z'))
  const timeZone = feed?.timezone ?? settings?.timezone ?? defaultModelScheduleZone
  const templateJobs = date === today ? models.flatMap(model => model.locations.map(city => ({
    model, city, firstKey: JSON.stringify([date, model.id, city, 1]), secondKey: JSON.stringify([date, model.id, city, 2]),
  }))) : []

  async function scheduleSavedRuns(
    runs: TemplateRun[],
    targetDate: string,
    upsertRun: (entry: TemplateRun) => void = entry =>
      setTemplateRuns(previous => previous.map(item => item.key === entry.key ? entry : item)),
  ) {
    const initialState = await readPostScheduleState()
    setScheduledRecords(initialState.scheduledRecords ?? {})
    setScannedEntries(initialState.entries)
    await Promise.all(runs.map(async run => {
      const title = run.title ?? run.copy?.title ?? ''
      if (run.savedId === undefined || !title) return
      const existing = scheduleRecordForRun(run, initialState.entries, initialState.scheduledRecords ?? {}, targetDate)
      if (isTemplateFullyScheduled(existing)) return
      setSchedulingKeys(previous => ({ ...previous, [run.key]: true }))
      const publishSched = (message: string, phase: ExecutionPhase = 'running') => {
        void publishExecutionStatus({ operationId: `schedule:${run.key}`, workflow: 'Scheduled Posting', message, phase })
      }
      publishSched('Initializing scheduled posting...')
      upsertRun({ ...run, scheduling: true, scheduleError: undefined, error: false, message: 'Initializing scheduled posting...' })
      try {
        const scheduled = await scheduleSavedTemplate(
          { savedId: run.savedId, title, date: targetDate },
          {
            focusFirstTab: false,
            autoPublish: true,
            onStatus: message => {
              publishSched(message)
              upsertRun({ ...run, scheduling: true, scheduleError: undefined, error: false, message })
            },
          },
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
          scheduleTabId: outcome?.tabs[0]?.tabId ?? run.scheduleTabId,
          message: fullyScheduled
            ? `Saved and scheduled (${nextRecord?.slots ?? 49} slots, 8:00 AM–8:00 PM).`
            : `Saved. ${issue ?? 'Scheduling incomplete.'}`,
        })
        if (issue) {
          publishSched('Scheduled posting failed.', 'failed')
          onNotify?.(issue, true)
        } else {
          publishSched('Scheduled posting completed.', 'completed')
          if (outcome) {
            onNotify?.(`Scheduled "${title}" across ${outcome.tabs.length} tabs (${outcome.totalSlots} slots, ${outcome.totalPublished}/${outcome.tabs.length} published).`)
          }
        }
      } catch (reason) {
        const message = errorMessage(reason)
        publishSched('Scheduled posting failed.', 'failed')
        upsertRun({ ...run, scheduling: false, scheduleError: message })
        onNotify?.(message, true)
      } finally {
        setSchedulingKeys(previous => {
          const { [run.key]: _, ...rest } = previous
          return rest
        })
      }
    }))
  }

  async function prepareTemplates(targetJobs = templateJobs) {
    const seenPairLocks = new Set<string>()
    const jobsToRun = targetJobs.filter(job => {
      const pairLock = templatePairLockName({ date, modelId: job.model.id, modelName: job.model.name, scheduledCity: job.city })
      if (runningJobsRef.current.has(job.firstKey) || runningJobsRef.current.has(pairLock) || seenPairLocks.has(pairLock)) {
        return false
      }
      seenPairLocks.add(pairLock)
      return true
    })
    if (!jobsToRun.length || savingPhotoFolder || checkingSave || removingResult) return
    const runKeys = new Set(jobsToRun.map(job => job.firstKey))
    const runLockNames = jobsToRun.map(job => templatePairLockName({
      date, modelId: job.model.id, modelName: job.model.name, scheduledCity: job.city,
    }))
    for (const key of runKeys) runningJobsRef.current.add(key)
    for (const lockName of runLockNames) runningJobsRef.current.add(lockName)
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
    setStages(runKeys, 'Checking permissions & existing templates…')
    setTemplateError('')
    setTemplatePairErrors(previous => {
      const next = { ...previous }
      for (const key of runKeys) delete next[key]
      return next
    })
    const order = new Map(templateJobs.flatMap(job => [job.firstKey, job.secondKey]).map((key, index) => [key, index]))
    const update = (entry: TemplateRun) => setTemplateRuns(previous => {
      const index = previous.findIndex(item => item.key === entry.key)
      return index < 0 ? [...previous, entry].sort((left, right) => (order.get(left.key) ?? 0) - (order.get(right.key) ?? 0)) :
        previous.map(item => item.key === entry.key ? entry : item)
    })
    try {
      const origins = ['https://skipthegames.com/*', 'https://*.skipthegames.com/*']
      if (!await chrome.permissions.contains({ origins }) && !await chrome.permissions.request({ origins })) {
        throw new Error('Chrome needs access to Skipthegames to prepare templates.')
      }
      const photoFolderPromise = modelPhotoFolderStore.read()
      const cityPlans = new Map<string, ReturnType<typeof resolvePostingCities>>()
      const earlierOpenings = new Map(templateRuns.flatMap(run => run.openingPattern ? [[run.key, run.openingPattern] as const] : []))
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
      async function loadTemplatesSnapshot(forceFresh = false) {
        if (forceFresh) {
          templatesLoadRef.current = undefined
        }
        if (!templatesLoadRef.current) {
          templatesLoadRef.current = (async () => {
            const fresh = await loadAccountTemplates(true).catch(() => undefined)
            const templates = fresh ?? await loadAccountTemplates()
            return { fresh, templates }
          })().finally(() => { templatesLoadRef.current = undefined })
        }
        return templatesLoadRef.current
      }
      async function processPair(job: typeof templateJobs[number]) {
        const publishTemplate = (key: string, number: 1 | 2, message: string, phase: ExecutionPhase = 'running') => {
          void publishExecutionStatus({ operationId: key, workflow: `Preparing Template ${number}`, message, phase })
        }
        publishTemplate(job.firstKey, 1, 'Starting template preparation...')
        publishTemplate(job.firstKey, 1, 'Checking for an existing template...')
        setStages([job.firstKey], 'Checking for an existing template...')
        const keys = new Set([job.firstKey, job.secondKey])
        const storage = await chrome.storage.local.get([templateSavesKey, legacyHiddenResultsKey])
        const stored = storage[templateSavesKey] as TemplateSaves | undefined
        const legacy = storage[legacyHiddenResultsKey] as HiddenTemplateResults | undefined
        const hidden = new Set(legacy?.date === date ? legacy.keys : [])
        const storedEntries = stored?.date === date ? stored.entries : []
        const saves = new Map<string, TemplateSave>()
        const saveStorageKeys = new Map<string, string>()
        const matchedFirst = findExistingSavedTemplate(storedEntries, stored?.date ?? date, {
          platform: 'skipthegames', date, modelId: job.model.id, modelName: job.model.name, scheduledCity: job.city, number: 1,
        })
        const matchedSecond = findExistingSavedTemplate(storedEntries, stored?.date ?? date, {
          platform: 'skipthegames', date, modelId: job.model.id, modelName: job.model.name, scheduledCity: job.city, number: 2,
        })
        if (matchedFirst) {
          saves.set(job.firstKey, { ...matchedFirst, key: job.firstKey })
          saveStorageKeys.set(job.firstKey, matchedFirst.key)
          if (matchedFirst.savedId !== undefined) {
            publishTemplate(job.firstKey, 1, 'Reusing the existing template...')
          }
        }
        if (matchedSecond) {
          saves.set(job.secondKey, { ...matchedSecond, key: job.secondKey })
          saveStorageKeys.set(job.secondKey, matchedSecond.key)
          if (matchedSecond.savedId !== undefined) {
            publishTemplate(job.secondKey, 2, 'Reusing the existing template...')
          }
        }
        const allSavedIds = new Set(storedEntries.flatMap(save => save.savedId === undefined ? [] : [save.savedId]))
        const kept = new Map<string, TemplateRun>()
        const editable = new Set<string>()
        async function writeSave(key: string, save?: TemplateSave) {
          const storageKey = saveStorageKeys.get(key) ?? key
          const recordToWrite = save ? { ...save, key: storageKey } : undefined
          await writeTemplateSave(date, storageKey, recordToWrite)
          if (save) {
            saves.set(key, { ...save, key })
            saveStorageKeys.set(key, storageKey)
          } else {
            saves.delete(key)
          }
        }
        let fresh: Awaited<ReturnType<typeof loadAccountTemplates>> | undefined
        let templates: Awaited<ReturnType<typeof loadAccountTemplates>> = []
        const needsAccountLookup =
          !matchedFirst || matchedFirst.savedId === undefined || hidden.has(matchedFirst.key) || hidden.has(job.firstKey) ||
          !matchedSecond || matchedSecond.savedId === undefined || hidden.has(matchedSecond.key) || hidden.has(job.secondKey)
        if (needsAccountLookup) {
          setStages([job.firstKey], 'Checking for an existing template...')
          const snapshot = await loadTemplatesSnapshot()
          fresh = snapshot.fresh
          templates = snapshot.templates
        }
        const listed = new Map(templates.map(item => [item.id, item]))
        for (const save of [...saves.values()]) {
          const run = templateRuns.find(item => item.key === save.key)
          const rawKey = saveStorageKeys.get(save.key) ?? save.key
          const id = save.savedId ?? (templates.length ? listedTemplateId(templates, save, date) : undefined) ??
            await savedTemplateOnTab(save.confirmationTabId ?? run?.tabId, save.title, save.previousIds)
          if ((hidden.has(save.key) || hidden.has(rawKey)) && fresh && (id === undefined || !listed.has(id))) {
            await writeSave(save.key)
            continue
          }
          if (id !== undefined && save.savedId === undefined) await writeSave(save.key, { ...save, savedId: id })
          const resultRun = templateSaveResult({ ...save, savedId: id }, run)
          kept.set(save.key, resultRun)
          if (resultRun.openingPattern) earlierOpenings.set(save.key, resultRun.openingPattern)
        }
        const claimedIds = new Set([...allSavedIds, ...[...saves.values()].flatMap(save => save.savedId === undefined ? [] : [save.savedId])])
        if (!kept.has(job.firstKey) && templates.length) {
          const existingAccountFirst = findMatchingAccountTemplate(
            templates,
            { date, modelName: job.model.name, city: job.city },
            claimedIds,
          )
          if (existingAccountFirst) {
            claimedIds.add(existingAccountFirst.id)
            const reusedSave: TemplateSave = {
              key: job.firstKey,
              platform: 'skipthegames',
              modelId: String(job.model.id),
              scheduledCity: job.city,
              model: job.model.name,
              city: job.city,
              number: 1,
              savedId: existingAccountFirst.id,
              title: sanitizePostingTitle(existingAccountFirst.title),
              previousIds: [],
            }
            publishTemplate(job.firstKey, 1, 'Reusing the existing template...')
            await writeSave(job.firstKey, reusedSave)
            const resultRun = templateSaveResult(reusedSave, templateRuns.find(item => item.key === job.firstKey))
            kept.set(job.firstKey, resultRun)
            publishTemplate(job.firstKey, 1, 'Template preparation completed.', 'completed')
          }
        }
        if (kept.get(job.firstKey)?.savedId !== undefined) {
          publishTemplate(job.firstKey, 1, 'Template preparation completed.', 'completed')
        }
        if (kept.get(job.secondKey)?.savedId !== undefined) {
          publishTemplate(job.secondKey, 2, 'Template preparation completed.', 'completed')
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
        const savedIds = new Set([...claimedIds, ...[...saves.values()].flatMap(save => save.savedId === undefined ? [] : [save.savedId])])
        async function preparePair() {
          const existingInitialFirst = kept.get(job.firstKey)
          const existingInitialSecond = kept.get(job.secondKey)
          if (existingInitialFirst && existingInitialSecond && !editable.has(job.firstKey) && !editable.has(job.secondKey)) return
          const photoFolder = await photoFolderPromise
          if (!photoFolder) {
            throw new Error('Choose the Model pics folder before preparing templates.')
          }
          let source: ReturnType<typeof readModelTemplateSource> | undefined
          const readSource = (statusKey = job.firstKey, statusNumber: 1 | 2 = 1) => (
            source ??= readModelTemplateSource(templates, job.model, job.city, savedIds, message => {
              publishTemplate(statusKey, statusNumber, message)
            })
          )
          let library: ReturnType<typeof loadModelPhotos> | undefined
          const readLibrary = () => (library ??= loadModelPhotos(job.model.name, photoFolder))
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
            publishTemplate(entry.key, entry.number, 'Creating a new template...')
            publishTemplate(entry.key, entry.number, 'Preparing selected photos...')
            update({ ...entry, message: 'Preparing selected photos...' })
            try {
              if (!geography.cities.length) throw new Error(geography.note ?? 'No posting locations were found.')
              const selection = await readPhotoSet(entry, otherFingerprintsOverride)
              const reference = await readSource(entry.key, entry.number)
              update({ ...entry, message: 'Generating posting title...' })
              const result = await prepareModelTemplate(reference, {
                date, timezone: timeZone, titleIndex: order.get(entry.key) ?? 0, titleCity: job.city,
              }, geography, { read: pairEarlierOpenings, reserve: pattern => earlierOpenings.set(entry.key, pattern) }, selection,
              message => {
                publishTemplate(entry.key, entry.number, message)
                update({ ...entry, message })
              })
              if (result.tabId !== undefined) {
                registerManagedTab(entry.key, result.tabId, { origin: 'https://skipthegames.com' })
              }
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
              if (run.error) {
                publishTemplate(entry.key, entry.number, result.photoError ? 'Photo upload failed.' : 'Template preparation failed.', 'failed')
              }
              return run.error ? undefined : run
            } catch (reason) {
              earlierOpenings.delete(entry.key)
              publishTemplate(entry.key, entry.number, 'Template preparation failed.', 'failed')
              update({ ...entry, error: true, message: errorMessage(reason) })
            }
          }
          try {
          const entry = { model: job.model.name, city: job.city }
          if (editable.has(job.firstKey) || editable.has(job.secondKey)) {
            setStages([job.firstKey], 'Preparing selected photos...')
            const photoCatalog = await readLibrary()
            if (photoCatalog.libraryError) throw new Error(photoCatalog.libraryError)
            await Promise.all([job.firstKey, job.secondKey].map(async key => {
              const run = kept.get(key)
              if (run?.tabId === undefined || !editable.has(key)) return
              publishTemplate(key, run.number, 'Uploading selected photos...')
              update({ ...run, error: false, message: 'Uploading selected photos...' })
              try {
                const reference = await readSource(key, run.number)
                const selection = await readPhotoSet(run)
                publishTemplate(key, run.number, 'Uploading selected photos...')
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
                if (failed) publishTemplate(key, run.number, 'Photo upload failed.', 'failed')
              } catch (reason) {
                publishTemplate(key, run.number, 'Photo upload failed.', 'failed')
                update({ ...run, error: true, message: 'Could not attach photos. ' + errorMessage(reason) })
              }
            }))
          }
          const existingFirst = kept.get(job.firstKey)
          let existingSecond = kept.get(job.secondKey)
          if (existingFirst && existingSecond) return
          const scheduledKey = postingCityKey(job.city)
          const firstSavedCities = selectedPostingCities(existingFirst)
          const secondSavedCities = selectedPostingCities(existingSecond)
          if (secondSavedCities.some(city => postingCityKey(city) === scheduledKey)) {
            throw new Error(`Template 2 already uses ${job.city}. That city belongs on Template 1.`)
          }
          const exclude = [...new Set([...job.model.locations, ...firstSavedCities, ...secondSavedCities].map(postingCityKey))]
            .filter(city => city !== scheduledKey)
          setStages([job.firstKey], 'Loading profile information...')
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
          if (!existingSecond && secondCity && templates.length) {
            const latestSaves = await readTemplateSaves()
            const latestClaimed = new Set([
              ...claimedIds,
              ...(latestSaves?.date === date ? latestSaves.entries : []).flatMap(entry => entry.savedId === undefined ? [] : [entry.savedId]),
            ])
            const existingAccountSecond = findMatchingAccountTemplate(
              templates,
              { date, modelName: job.model.name, city: secondCity },
              latestClaimed,
            )
            if (existingAccountSecond) {
              claimedIds.add(existingAccountSecond.id)
              savedIds.add(existingAccountSecond.id)
              const reusedSave: TemplateSave = {
                key: job.secondKey,
                platform: 'skipthegames',
                modelId: String(job.model.id),
                scheduledCity: job.city,
                model: job.model.name,
                city: secondCity,
                number: 2,
                savedId: existingAccountSecond.id,
                title: sanitizePostingTitle(existingAccountSecond.title),
                previousIds: [],
              }
              publishTemplate(job.secondKey, 2, 'Reusing the existing template...')
              await writeSave(job.secondKey, reusedSave)
              existingSecond = templateSaveResult(reusedSave, templateRuns.find(item => item.key === job.secondKey))
              kept.set(job.secondKey, existingSecond)
              update(existingSecond)
              publishTemplate(job.secondKey, 2, 'Template preparation completed.', 'completed')
            }
          }
          if (!existingFirst && !existingSecond && secondCity) {
            const photoCatalog = await readLibrary()
            if (photoCatalog.libraryError) throw new Error(photoCatalog.libraryError)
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
          } finally {
            if (source) {
              const resolvedSource = await source.catch(() => undefined)
              if (resolvedSource?.tabId !== undefined) {
                await closeManagedTab('template-source:' + resolvedSource.tabId, resolvedSource.tabId, { origin: 'https://skipthegames.com' })
              }
            }
          }
        }
        async function finalize(run: TemplateRun) {
          const { key, tabId, model, city, number, cities, openingPattern, copy, previousIds, photoBadge, photoFingerprints } = run
          if (tabId === undefined || !copy || saves.has(key)) return
          publishTemplate(key, number, 'Saving template...')
          update({ ...run, error: false, message: 'Saving template...' })
          const title = sanitizePostingTitle(copy.title)
          const save: TemplateSave = { key, platform: 'skipthegames', modelId: String(job.model.id), scheduledCity: job.city,
            model, city, number, cities, openingPattern, photoBadge, photoFingerprints, title,
            previousIds: previousIds ?? templateIdsForTitle(templates, title), confirmationTabId: tabId, baselineBeforeProofread: true }
          try {
            if (modelScheduleDate(timeZone) !== date) throw new Error('The scheduled day changed before the template could be saved.')
            try { await saveModelTemplate(tabId, title, () => writeSave(key, save)) }
            catch (reason) {
              if (!saves.has(key)) throw reason
              if (reason instanceof TemplateActionRejected) {
                await writeSave(key)
                throw reason
              }
            }
            const savedId = await confirmTemplateSave(save, date, 4)
            if (savedId !== undefined) {
              const confirmed = { ...save, savedId }
              await writeSave(key, confirmed)
              await closeManagedTabs(key)
              const savedRun = templateSaveResult(confirmed, { ...run, tabId: undefined })
              kept.set(key, savedRun)
              update(savedRun)
              publishTemplate(key, number, 'Template preparation completed.', 'completed')
              return savedRun
            }
            const pendingRun = templateSaveResult(save, run)
            kept.set(key, pendingRun)
            update(pendingRun)
            publishTemplate(key, number, 'Template preparation completed.', 'completed')
            return pendingRun
          } catch (reason) {
            const fallback = saves.has(key) ? templateSaveResult(save, run) : { ...run, tabId: undefined, error: true, message: errorMessage(reason) }
            if (!saves.has(key)) await closeManagedTabs(key)
            kept.set(key, fallback)
            update(fallback)
            if (fallback.error) publishTemplate(key, number, 'Template preparation failed.', 'failed')
            return fallback
          }
        }
        await preparePair()
        const pair = [kept.get(job.firstKey), kept.get(job.secondKey)].filter(run => run !== undefined)
        const drafts = pair.filter(run => !saves.has(run.key))
        const scheduleOne = (entry: TemplateRun) => scheduleSavedRuns([entry], date, updated => {
          kept.set(updated.key, updated)
          update(updated)
        })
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
          const assignedCities = pair.flatMap(selectedPostingCities).map(postingCityKey)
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
              publishTemplate(run.key, run.number, 'Saving template...')
              update({ ...run, error: false, message: 'Saving template...' })
              await createTemplateProofread(run.tabId, run.copy.title, run.city, selectedPostingCities(run))
              return run
            } catch (reason) {
              await closeManagedTabs(run.key)
              const failedRun = { ...run, tabId: undefined, error: true, message: errorMessage(reason) }
              kept.set(run.key, failedRun)
              update(failedRun)
              publishTemplate(run.key, run.number, 'Template preparation failed.', 'failed')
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
        const pairLock = templatePairLockName({ date, modelId: job.model.id, modelName: job.model.name, scheduledCity: job.city })
        try {
          await withSerializedLock(pairLock, () => processPair(job))
        } catch (reason) {
          void publishExecutionStatus({
            operationId: job.firstKey,
            workflow: 'Preparing Template 1',
            message: 'Template preparation failed.',
            phase: 'failed',
          })
          setTemplatePairErrors(previous => ({ ...previous, [job.firstKey]: errorMessage(reason) }))
        } finally {
          runningJobsRef.current.delete(job.firstKey)
          runningJobsRef.current.delete(pairLock)
          setStages([job.firstKey], undefined)
          setRunningJobs(previous => {
            const { [job.firstKey]: _, ...rest } = previous
            return rest
          })
        }
      }))
    } catch (reason) {
      setTemplateError(errorMessage(reason))
      for (const key of runKeys) runningJobsRef.current.delete(key)
      for (const lockName of runLockNames) runningJobsRef.current.delete(lockName)
      setStages(runKeys, undefined)
      setRunningJobs(previous => {
        const next = { ...previous }
        for (const key of runKeys) delete next[key]
        return next
      })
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
          await updateTemplateSaves(date, entries => entries.map(entry => entry.key === save.key ? checked : entry))
        }
        if (savedId !== undefined && (save.confirmationTabId ?? run.tabId) !== undefined) {
          await closeManagedTab(run.key, (save.confirmationTabId ?? run.tabId)!, { origin: 'https://skipthegames.com' })
        }
        const result = templateSaveResult(checked, savedId !== undefined ? { ...run, tabId: undefined } : run)
        setTemplateRuns(previous => previous.map(entry => entry.key === run.key ? result : entry))
        if (result.savedId !== undefined) confirmedRun = result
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
        if (stored?.date === date && stored.entries.some(save => save.key === key)) {
          await updateTemplateSaves(date, entries => entries.filter(save => save.key !== key))
        }
        if (hidden?.date === date && hidden.keys.includes(key)) {
          await chrome.storage.local.set({
            [legacyHiddenResultsKey]: { date, keys: hidden.keys.filter(hiddenKey => hiddenKey !== key) },
          })
        }
        await closeManagedTabs(key)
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
        if (next?.feed) setFeed(next.feed)
      }
      if (POST_SCHEDULE_STORAGE_KEY in changes) {
        const nextPostState = changes[POST_SCHEDULE_STORAGE_KEY].newValue as PostScheduleState | undefined
        setScheduledRecords(nextPostState?.scheduledRecords ?? {})
        setScannedEntries(Array.isArray(nextPostState?.entries) ? nextPostState.entries : [])
      }
    }
    chrome.storage.onChanged.addListener(change)
    void chrome.storage.local.get([
      modelScheduleSettingsKey, modelScheduleResultKey, templateSavesKey, legacyHiddenResultsKey, POST_SCHEDULE_STORAGE_KEY,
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
      if (saved) { setUrl(saved.url); setTimezone(saved.timezone) }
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

  function renderTemplateCell(run?: TemplateRun, rowPreparing = preparingTemplate) {
    if (!run) return <td>—</td>
    const cityCount = selectedPostingCities(run).length
    const scheduleRecord = scheduleRecordForRun(run, scannedEntries, scheduledRecords, date)
    const fullyScheduled = isTemplateFullyScheduled(scheduleRecord)
    const busy = rowPreparing || Boolean(checkingSave || removingResult || schedulingKeys[run.key])
    return <td className="schedule-template-result">
      <div className="schedule-template-result-actions">
        {run.tabId !== undefined || run.savedId !== undefined ?
          <button type="button" className="link-button" aria-label={`Open Template ${run.number} for ${run.model} in ${run.city}`} onClick={() => openTemplate(run)}>
            {run.city}
          </button> : <strong>{run.city}</strong>}
        {run.savedId !== undefined && <span>Saved</span>}
        {scheduleRecord && <span className={fullyScheduled ? 'post-status-scheduled' : 'post-status-partial'}>
          <CheckCircle2 size={13} aria-hidden="true" />
          {fullyScheduled ? `Scheduled (${scheduleRecord.slots} slots)` : `Partial (${scheduleRecord.published}/${scheduleRecord.tabs})`}
        </span>}
      </div>
      {run.cities?.length ? <p className="schedule-feedback">
        {cityCount} posting {cityCount === 1 ? 'city' : 'cities'}
      </p> : null}
      {run.photoBadge && !run.error && <p className="schedule-feedback">{run.photoBadge}</p>}
      {run.error && <p className="notice error schedule-result-error" role="alert">{run.message}</p>}
      {run.scheduleError && <p className="notice error schedule-result-error" role="alert">{run.scheduleError}</p>}
      {(run.scheduling || (rowPreparing && !run.error && !run.pendingSave && run.savedId === undefined)) &&
        <p className="schedule-feedback" role="status">{run.message}</p>}
      <div className="schedule-template-result-actions">
        {run.pendingSave && <button type="button" className="link-button" disabled={busy || anyScheduling}
          aria-label={`Check save for Template ${run.number} for ${run.model} in ${run.city}`}
          onClick={() => void checkTemplateSave(run)}>{checkingSave === run.key ? 'Checking…' : 'Check save'}</button>}
        {run.savedId !== undefined && !fullyScheduled && <button type="button" className="link-button" disabled={busy}
          aria-label={`Schedule Template ${run.number} for ${run.model} in ${run.city}`}
          onClick={() => void scheduleSingleTemplate(run)}>{schedulingKeys[run.key] ? 'Scheduling…' : scheduleRecord || run.scheduleError ? 'Retry scheduling' : 'Schedule posts'}</button>}
        <button type="button" className="link-button" aria-label={`Remove Template ${run.number} for ${run.model} in ${run.city} from Schedules`}
          title="Clear this result so the template can be created again" disabled={busy || anyScheduling}
          onClick={() => void removeTemplateResult(run.key)}>{removingResult === run.key ? 'Removing…' : 'Remove result'}</button>
      </div>
    </td>
  }

  return <>
    <header className="schedules-heading">
      <div>
        <h1>Schedules</h1>
        <p><time dateTime={date}>{displayDate}</time><span aria-hidden="true">·</span>{timeZone.replaceAll('_', ' ')}</p>
      </div>
      <div className="schedule-date-controls" role="group" aria-label="Schedule date">
        <button type="button" className="button secondary small" disabled={clearingStorage || preparingTemplate}
          onClick={() => void clearAllStorage()}>{clearingStorage ? 'Clearing…' : 'Clear storage'}</button>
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
        {templateError && <p className="notice error" role="alert">{templateError}</p>}
        {models.length > 0 ? <div className="schedule-table">
          <table className={date === today ? 'schedule-table-with-progress' : undefined}>
            <thead><tr><th scope="col">Model</th><th scope="col">Scheduled location</th>{date === today && <>
              <th scope="col">Template 1</th><th scope="col">Template 2</th><th scope="col">Progress</th>
            </>}</tr></thead>
            <tbody>{models.flatMap(model => model.locations.map(city => {
              const job = templateJobs.find(job => job.model.id === model.id && job.city === city)
              const first = templateRuns.find(run => run.key === job?.firstKey)
              const second = templateRuns.find(run => run.key === job?.secondKey)
              const shownRuns = [first, second].filter(run => run !== undefined)
              const saved = shownRuns.filter(run => run.savedId !== undefined).length
              const scheduled = shownRuns.filter(run => isTemplateFullyScheduled(scheduleRecordForRun(run, scannedEntries, scheduledRecords, date))).length
              const unavailable = postingCityCount(...shownRuns.map(run => run.cities?.filter(place => place.unavailable).map(place => place.city) ?? []))
              const preparingModel = Boolean(job && runningJobs[job.firstKey])
              const pairError = job && templatePairErrors[job.firstKey]
              const count = `${saved}/2 saved`
              const schedulingNow = shownRuns.some(run => run.scheduling)
              const allDone = saved === 2 && scheduled === 2
              const scheduleHasIssue = shownRuns.some(run => {
                if (run.scheduleError) return true
                const rec = scheduleRecordForRun(run, scannedEntries, scheduledRecords, date)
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
              return <tr key={JSON.stringify([model.id, city])}>
                <th scope="row">{model.name}</th>
                <td><span className="schedule-table-location"><MapPin size={15} aria-hidden="true" />{city}</span></td>
                {job && <>{renderTemplateCell(first, preparingModel)}{renderTemplateCell(second, preparingModel)}<td>
                  <span role="status">{status}</span>
                  {shownRuns.some(run => run.cities?.length) && <p className="schedule-feedback">
                    {postingCityCount(...shownRuns.map(selectedPostingCities))} distinct posting cities
                  </p>}
                  {unavailable > 0 && <p className="schedule-feedback">
                    {unavailable} nearby {unavailable === 1 ? 'town missing' : 'towns missing'} from the picker
                  </p>}
                  {pairError && <p className="notice error schedule-result-error" role="alert">{pairError}</p>}
                  {!allDone && <div className="schedule-row-action">
                    <button
                      type="button"
                      className="button secondary small"
                      disabled={preparingModel || schedulingNow || savingPhotoFolder || Boolean(checkingSave || removingResult)}
                      aria-label={`Start automation for ${model.name} in ${city}`}
                      onClick={() => void prepareTemplates([job])}
                    >
                      {preparingModel ? (schedulingNow ? 'Scheduling…' : 'Running…') : saved === 2 ? 'Schedule posts' : 'Start'}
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
            : settings ? 'No model schedule available for this date.' : 'Connect the API or import a file under Schedule source.'}</p>
        </div>}
        {templateJobs.length > 0 && <div className="schedule-template-action">
          <ModelPhotoPicker disabled={preparingTemplate || anyScheduling} onSavingChange={setSavingPhotoFolder} />
          <button className="button primary small" disabled={preparingTemplate || savingPhotoFolder || Boolean(checkingSave || removingResult) || anyScheduling} onClick={() => void prepareTemplates()}>
            {preparingTemplate
              ? (anyScheduling ? 'Preparing, saving, and scheduling in parallel…' : 'Preparing and saving all models’ templates…')
              : 'Prepare, save, and schedule all models’ templates'}
          </button>
          {templateError && <p className="notice error" role="alert">{templateError}</p>}
          {!preparingTemplate && templateRuns.length > 0 && <details><summary>View template results</summary><ul className="schedule-template-runs" aria-label="Template results">
            {templateRuns.map(run => <li key={run.key}>
              <strong>{run.model} · Template {run.number} · {run.city}</strong>
              <p className={run.error ? 'notice error' : 'schedule-feedback'}>{run.message}</p>
              {run.cities?.length ? <details className="schedule-city-estimates">
                <summary>City and drive estimates</summary>
                <table>
                  <thead><tr><th scope="col">City</th><th scope="col">State or region</th><th scope="col">Drive from scheduled city</th><th scope="col">Posting status</th></tr></thead>
                  <tbody>{run.cities.map(place => <tr key={place.city}>
                    <th scope="row">{place.city}</th><td>{place.region}</td>
                    <td>{place.drive ? formatDriveEstimate(place.drive) : postingCityKey(place.city) === postingCityKey(run.city) ? 'Primary city' : '—'}</td><td>{place.added ? 'Added' : place.unavailable ? 'Missing from the Skipthegames picker' : 'Not added'}</td>
                  </tr>)}</tbody>
                </table>
                {run.cities.some(place => place.drive?.distanceKm !== undefined) && <p className="schedule-feedback">
                  Routes by <a href="https://project-osrm.org/" target="_blank" rel="noreferrer">OSRM</a> with{' '}
                  <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap data</a>.
                </p>}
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
