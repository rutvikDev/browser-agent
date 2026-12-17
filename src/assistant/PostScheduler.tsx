import { useEffect, useState } from 'react'
import { CalendarDays, CalendarPlus, CheckCircle2, ExternalLink, RefreshCw, Search } from 'lucide-react'
import { errorMessage } from '../data'
import { publishExecutionStatus } from './executionStatus'
import {
  DEFAULT_SCHEDULE_TABS,
  MAX_SCHEDULE_SLOTS,
  POST_SCHEDULE_STORAGE_KEY,
  expandScheduleSlots,
  filterTemplateEntries,
  focusTab,
  isTemplateFullyScheduled,
  localDateYmd,
  openScheduleBatchForTemplate,
  readPostScheduleState,
  scanAllTemplates,
  templateRunKey,
  updatePostScheduleState,
  type PostScheduleState,
  type ScheduledRecord,
  type TemplateScheduleEntry,
} from './skipTheGamesSchedule'

export function PostScheduler({
  notify,
  embedded = false,
}: {
  notify: (message: string, error?: boolean) => void
  embedded?: boolean
}) {
  const today = localDateYmd()
  const [entries, setEntries] = useState<TemplateScheduleEntry[]>([])
  const [scannedAt, setScannedAt] = useState<string>()
  const [scanTabId, setScanTabId] = useState<number>()
  const [scheduleTabId, setScheduleTabId] = useState<number>()
  const [scheduledRecords, setScheduledRecords] = useState<Record<string, ScheduledRecord>>({})
  const [neverPostedOnly, setNeverPostedOnly] = useState(true)
  const [dateFilterEnabled, setDateFilterEnabled] = useState(true)
  const [createdDate, setCreatedDate] = useState(today)
  const [query, setQuery] = useState('')
  const [scanning, setScanning] = useState(false)
  const [openingKey, setOpeningKey] = useState<string>()
  const [expandingSlots, setExpandingSlots] = useState(false)
  const [error, setError] = useState('')

  function applySavedState(saved: PostScheduleState | undefined) {
    if (!saved) return
    if (Array.isArray(saved.entries)) setEntries(saved.entries)
    setScannedAt(saved.scannedAt)
    setScanTabId(saved.scanTabId)
    setScheduleTabId(saved.scheduleTabId)
    setScheduledRecords(saved.scheduledRecords && typeof saved.scheduledRecords === 'object' ? saved.scheduledRecords : {})
  }

  useEffect(() => {
    if (!globalThis.chrome?.storage?.local) return
    let mounted = true
    readPostScheduleState().then(saved => {
      if (mounted) applySavedState(saved)
    }).catch(() => undefined)
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !(POST_SCHEDULE_STORAGE_KEY in changes)) return
      applySavedState(changes[POST_SCHEDULE_STORAGE_KEY].newValue as PostScheduleState | undefined)
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => {
      mounted = false
      chrome.storage.onChanged.removeListener(onChanged)
    }
  }, [])

  async function handleScan() {
    if (scanning || openingKey || expandingSlots) return
    setScanning(true)
    setError('')
    const opId = 'post-scheduler-scan'
    const publish = (message: string, phase: 'running' | 'completed' | 'failed' = 'running') => {
      void publishExecutionStatus({ operationId: opId, workflow: 'Scheduled Posting', message, phase })
    }
    publish('Checking scheduled slots...')
    try {
      const result = await scanAllTemplates({ tabId: scanTabId, focusTab: false, closeTab: true, onStatus: message => publish(message) })
      const nextState = await updatePostScheduleState(current => ({
        ...current,
        entries: result.entries,
        scannedAt: result.scannedAt,
        scanTabId: result.createdTab ? undefined : result.tabId,
      }))
      applySavedState(nextState)
      const neverCount = result.entries.filter(item => item.neverPosted).length
      const todayCount = result.entries.filter(item => item.neverPosted && item.createdOn === today).length
      publish('Scheduled posting completed.', 'completed')
      notify(`Scanned ${result.entries.length} templates (${todayCount} never posted today, ${neverCount} never posted total).`)
    } catch (err) {
      const message = errorMessage(err)
      publish('Scheduled posting failed.', 'failed')
      setError(message)
      notify(message, true)
    } finally {
      setScanning(false)
    }
  }

  function entryKey(entry: TemplateScheduleEntry) {
    return `${entry.id ?? 'row'}-${entry.rowIndex}-${entry.title}`
  }

  async function handleOpenSchedule(entry: TemplateScheduleEntry) {
    if (scanning || openingKey || expandingSlots) return
    const key = entryKey(entry)
    setOpeningKey(key)
    setError('')
    const opId = `post-schedule:${key}`
    const publish = (message: string, phase: 'running' | 'completed' | 'failed' = 'running') => {
      void publishExecutionStatus({ operationId: opId, workflow: 'Scheduled Posting', message, phase })
    }
    publish('Initializing scheduled posting...')
    try {
      const result = await openScheduleBatchForTemplate(entry, {
        tabCount: DEFAULT_SCHEDULE_TABS,
        slotsPerTab: MAX_SCHEDULE_SLOTS,
        focusFirstTab: true,
        autoPublish: true,
        onStatus: message => publish(message),
      })
      const primaryTabId = result.tabs[0]?.tabId
      const closedTabIds = new Set(result.closedTabs ?? [])
      const runKey = templateRunKey(entry)
      const record: ScheduledRecord = {
        scheduledAt: new Date().toISOString(),
        tabs: result.tabs.length,
        slots: result.totalSlots,
        published: result.totalPublished,
      }
      const nextState = await updatePostScheduleState(current => ({
        ...current,
        entries: entries.length ? entries : current.entries,
        scannedAt: scannedAt ?? current.scannedAt,
        scanTabId: scanTabId ?? current.scanTabId,
        scheduleTabId: primaryTabId !== undefined && !closedTabIds.has(primaryTabId)
          ? primaryTabId
          : (current.scheduleTabId !== undefined && !closedTabIds.has(current.scheduleTabId) ? current.scheduleTabId : undefined),
        scheduledRecords: {
          ...(current.scheduledRecords ?? {}),
          [runKey]: record,
        },
      }))
      applySavedState(nextState)
      const publishIssues = result.tabs.map(tab => tab.publishError).filter((item): item is string => Boolean(item))
      if (publishIssues.length) {
        setError(publishIssues[0])
        publish('Scheduled posting failed.', 'failed')
      } else {
        publish('Scheduled posting completed.', 'completed')
      }
      notify(
        `Opened ${result.tabs.length} tabs for "${entry.title}" · ${result.totalSlots} slots · ${result.totalTimesFilled} times set · ${result.totalPublished}/${result.tabs.length} published.`,
        publishIssues.length > 0,
      )
    } catch (err) {
      const message = errorMessage(err)
      publish('Scheduled posting failed.', 'failed')
      setError(message)
      notify(message, true)
    } finally {
      setOpeningKey(undefined)
    }
  }

  async function handleExpandSlots() {
    if (scheduleTabId === undefined || scanning || openingKey || expandingSlots) return
    setExpandingSlots(true)
    setError('')
    try {
      const result = await expandScheduleSlots(scheduleTabId, MAX_SCHEDULE_SLOTS)
      await focusTab(scheduleTabId).catch(() => undefined)
      notify(`Prepared ${result.finalSlots} schedule slots (${result.clicksPerformed} add clicks).`)
    } catch (err) {
      const message = errorMessage(err)
      setError(message)
      notify(message, true)
    } finally {
      setExpandingSlots(false)
    }
  }

  const neverPostedEntries = entries.filter(item => item.neverPosted)
  const todayNeverPostedCount = entries.filter(item => item.neverPosted && item.createdOn === today).length
  const activeDateFilter = dateFilterEnabled ? createdDate : ''
  const filteredEntries = filterTemplateEntries(entries, {
    neverPostedOnly,
    createdDate: activeDateFilter,
    query,
  })
  const isEntryScheduled = (entry: TemplateScheduleEntry) => isTemplateFullyScheduled(scheduledRecords[templateRunKey(entry)])
  const firstSchedulable = filteredEntries.find(
    item => item.neverPosted && item.hasScheduleControl && !isEntryScheduled(item),
  )

  const actionControls = (
    <div className="post-schedule-actions">
      <div className="schedule-date-controls" role="group" aria-label="Date created filter">
        <button
          type="button"
          className="schedule-today"
          disabled={dateFilterEnabled && createdDate === today}
          onClick={() => {
            setDateFilterEnabled(true)
            setCreatedDate(today)
          }}
        >
          Today
        </button>
        <div className="schedule-date-stepper">
          <input
            type="date"
            aria-label="Date created (YYYY-MM-DD)"
            value={createdDate}
            onChange={event => {
              const value = event.currentTarget.value
              if (!value || /^\d{4}-\d{2}-\d{2}$/.test(value)) {
                setCreatedDate(value || today)
                setDateFilterEnabled(true)
              }
            }}
          />
        </div>
      </div>
      <button className="button primary small" disabled={scanning || Boolean(openingKey) || expandingSlots} onClick={() => void handleScan()}>
        <RefreshCw size={15} aria-hidden="true" />
        {scanning ? 'Scanning…' : 'Scan templates'}
      </button>
      {firstSchedulable && <button className="button secondary small" disabled={scanning || Boolean(openingKey) || expandingSlots} onClick={() => void handleOpenSchedule(firstSchedulable)}>
        <CalendarPlus size={15} aria-hidden="true" />
        Schedule first
      </button>}
      {scheduleTabId !== undefined && <button className="button secondary small" disabled={scanning || Boolean(openingKey) || expandingSlots} onClick={() => void handleExpandSlots()}>
        <CalendarPlus size={15} aria-hidden="true" />
        {expandingSlots ? 'Adding slots…' : `Add ${MAX_SCHEDULE_SLOTS} slots`}
      </button>}
      {scheduleTabId !== undefined && <button className="button secondary small" onClick={() => void focusTab(scheduleTabId).catch(err => notify(errorMessage(err), true))}>
        <ExternalLink size={15} aria-hidden="true" />
        Open tab
      </button>}
    </div>
  )

  return <>
    {!embedded && <header className="schedules-heading">
      <div>
        <h1>Post Scheduling</h1>
        <p>
          <span>{dateFilterEnabled ? <>Date created <time dateTime={createdDate}>{createdDate}</time></> : 'All dates'}</span>
          {scannedAt && <>
            <span aria-hidden="true">·</span>
            <span>Updated <time dateTime={scannedAt}>{new Date(scannedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></span>
          </>}
        </p>
      </div>
      {actionControls}
    </header>}

    {error && <p className="notice error" role="alert">{error}</p>}

    <section className="panel schedule-models" aria-labelledby="post-schedule-templates-title">
      <div className="panel-head">
        <div>
          <h2 id="post-schedule-templates-title">{embedded ? 'Post Scheduling · Skipthegames Templates' : 'Skipthegames Templates'}</h2>
          <p className="schedule-feedback">
            {entries.length
              ? `${todayNeverPostedCount} never posted today · ${neverPostedEntries.length} never posted total · ${entries.length} scanned`
              : 'Saved templates auto-schedule after creation, or click "Scan templates" to check Skipthegames manually.'}
            {embedded && scannedAt ? ` · Updated ${new Date(scannedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
          </p>
        </div>
        {entries.length > 0 && <span className="schedule-model-count">{filteredEntries.length} shown</span>}
      </div>

      {embedded && <div className="post-schedule-toolbar">{actionControls}</div>}

      <div className="post-schedule-toolbar">
        <div className="post-schedule-segmented" role="group" aria-label="Posting status filter">
          <button
            type="button"
            aria-pressed={neverPostedOnly}
            onClick={() => setNeverPostedOnly(true)}
          >
            Never posted ({neverPostedEntries.length})
          </button>
          <button
            type="button"
            aria-pressed={!neverPostedOnly}
            onClick={() => setNeverPostedOnly(false)}
          >
            All ({entries.length})
          </button>
        </div>

        <div className="post-schedule-segmented" role="group" aria-label="Date created scope">
          <button
            type="button"
            aria-pressed={dateFilterEnabled}
            onClick={() => setDateFilterEnabled(true)}
          >
            Date: {createdDate}
          </button>
          <button
            type="button"
            aria-pressed={!dateFilterEnabled}
            onClick={() => setDateFilterEnabled(false)}
          >
            All dates
          </button>
        </div>

        <label className="post-schedule-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            aria-label="Filter templates"
            placeholder="Search template or city…"
            value={query}
            onChange={event => setQuery(event.currentTarget.value)}
          />
        </label>
      </div>

      {filteredEntries.length > 0 ? <div className="schedule-table">
        <table className="post-schedule-table">
          <thead>
            <tr>
              <th scope="col">Template name</th>
              <th scope="col">Category</th>
              <th scope="col">Last posted</th>
              <th scope="col">Date created</th>
              <th scope="col">Action</th>
            </tr>
          </thead>
          <tbody>
            {filteredEntries.map(entry => {
              const key = entryKey(entry)
              const busy = openingKey === key
              const record = scheduledRecords[templateRunKey(entry)]
              const fullyScheduled = Boolean(record && record.published > 0 && record.published === record.tabs)
              return <tr key={key}>
                <th scope="row">
                  <div>{entry.title}</div>
                  {entry.id !== undefined && <small className="schedule-feedback">ID {entry.id}</small>}
                </th>
                <td>{entry.category || '—'}</td>
                <td>
                  <div className="post-status-cell">
                    <span className={entry.neverPosted ? 'post-status-never' : 'post-status-posted'}>
                      {entry.lastPosted || '—'}
                    </span>
                    {record && <span className={fullyScheduled ? 'post-status-scheduled' : 'post-status-partial'}>
                      <CheckCircle2 size={13} aria-hidden="true" />
                      {fullyScheduled ? `Scheduled (${record.slots} slots)` : `Partial (${record.published}/${record.tabs})`}
                    </span>}
                  </div>
                </td>
                <td>{entry.createdOn || '—'}</td>
                <td>
                  <div className="post-row-actions">
                    <button
                      className="button secondary small"
                      disabled={!entry.hasScheduleControl || scanning || Boolean(openingKey) || expandingSlots || fullyScheduled}
                      onClick={() => void handleOpenSchedule(entry)}
                    >
                      {busy ? 'Opening 4 tabs…' : fullyScheduled ? 'Scheduled' : 'Schedule (8am–8pm)'}
                    </button>
                    {fullyScheduled && <button
                      type="button"
                      className="link-button post-rerun-link"
                      disabled={!entry.hasScheduleControl || scanning || Boolean(openingKey) || expandingSlots}
                      onClick={() => void handleOpenSchedule(entry)}
                    >
                      Run again
                    </button>}
                  </div>
                </td>
              </tr>
            })}
          </tbody>
        </table>
      </div> : <div className="schedule-empty">
        <CalendarDays size={22} aria-hidden="true" />
        <p>
          {entries.length === 0
            ? 'No templates scanned yet. Sign in to skipthegames.com in Chrome and click "Scan templates".'
            : dateFilterEnabled && activeDateFilter
              ? `No ${neverPostedOnly ? '"never posted" ' : ''}templates created on ${activeDateFilter}.`
              : neverPostedOnly && neverPostedEntries.length === 0
                ? 'No templates currently show "never posted".'
                : 'No templates match your search.'}
        </p>
      </div>}
    </section>
  </>
}
