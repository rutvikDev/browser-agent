import { useEffect, useState } from 'react'
import { CalendarDays, CalendarPlus, CheckCircle2, ExternalLink, RefreshCw, Search } from 'lucide-react'
import { errorMessage } from '../data'
import {
  DEFAULT_SCHEDULE_TABS,
  MAX_SCHEDULE_SLOTS,
  expandScheduleSlots,
  filterTemplateEntries,
  focusTab,
  localDateYmd,
  openScheduleBatchForTemplate,
  scanAllTemplates,
  templateRunKey,
  type TemplateScheduleEntry,
} from './skipTheGamesSchedule'

const STORAGE_KEY = 'post-scheduling-state'

type ScheduledRecord = {
  scheduledAt: string
  tabs: number
  slots: number
  published: number
}

type PersistedState = {
  entries: TemplateScheduleEntry[]
  scannedAt?: string
  scanTabId?: number
  scheduleTabId?: number
  scheduledRecords?: Record<string, ScheduledRecord>
}

export function PostScheduler({ notify }: { notify: (message: string, error?: boolean) => void }) {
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

  useEffect(() => {
    if (!globalThis.chrome?.storage?.local) return
    let mounted = true
    chrome.storage.local.get(STORAGE_KEY).then(result => {
      if (!mounted) return
      const saved = result[STORAGE_KEY] as PersistedState | undefined
      if (!saved) return
      if (Array.isArray(saved.entries)) setEntries(saved.entries)
      if (saved.scannedAt) setScannedAt(saved.scannedAt)
      if (typeof saved.scanTabId === 'number') setScanTabId(saved.scanTabId)
      if (typeof saved.scheduleTabId === 'number') setScheduleTabId(saved.scheduleTabId)
      if (saved.scheduledRecords && typeof saved.scheduledRecords === 'object') {
        setScheduledRecords(saved.scheduledRecords)
      }
    }).catch(() => undefined)
    return () => { mounted = false }
  }, [])

  function persist(next: PersistedState) {
    if (!globalThis.chrome?.storage?.local) return
    void chrome.storage.local.set({ [STORAGE_KEY]: next }).catch(() => undefined)
  }

  async function handleScan() {
    if (scanning || openingKey || expandingSlots) return
    setScanning(true)
    setError('')
    try {
      const result = await scanAllTemplates({ tabId: scanTabId, focusTab: false })
      setEntries(result.entries)
      setScannedAt(result.scannedAt)
      setScanTabId(result.tabId)
      persist({
        entries: result.entries,
        scannedAt: result.scannedAt,
        scanTabId: result.tabId,
        scheduleTabId,
        scheduledRecords,
      })
      const neverCount = result.entries.filter(item => item.neverPosted).length
      const todayCount = result.entries.filter(item => item.neverPosted && item.createdOn === today).length
      notify(`Scanned ${result.entries.length} templates (${todayCount} never posted today, ${neverCount} never posted total).`)
    } catch (err) {
      const message = errorMessage(err)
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
    try {
      const result = await openScheduleBatchForTemplate(entry, {
        tabCount: DEFAULT_SCHEDULE_TABS,
        slotsPerTab: MAX_SCHEDULE_SLOTS,
        focusFirstTab: true,
        autoPublish: true,
      })
      const primaryTabId = result.tabs[0]?.tabId
      const runKey = templateRunKey(entry)
      const nextRecords: Record<string, ScheduledRecord> = {
        ...scheduledRecords,
        [runKey]: {
          scheduledAt: new Date().toISOString(),
          tabs: result.tabs.length,
          slots: result.totalSlots,
          published: result.totalPublished,
        },
      }
      setScheduleTabId(primaryTabId)
      setScheduledRecords(nextRecords)
      persist({
        entries,
        scannedAt,
        scanTabId,
        scheduleTabId: primaryTabId,
        scheduledRecords: nextRecords,
      })
      const publishIssues = result.tabs.map(tab => tab.publishError).filter((item): item is string => Boolean(item))
      if (publishIssues.length) {
        setError(publishIssues[0])
      }
      notify(
        `Opened ${result.tabs.length} tabs for "${entry.title}" · ${result.totalSlots} slots · ${result.totalTimesFilled} times set · ${result.totalPublished}/${result.tabs.length} published.`,
        publishIssues.length > 0,
      )
    } catch (err) {
      const message = errorMessage(err)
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
  const isEntryScheduled = (entry: TemplateScheduleEntry) => {
    const record = scheduledRecords[templateRunKey(entry)]
    return Boolean(record && record.published > 0 && record.published === record.tabs)
  }
  const firstSchedulable = filteredEntries.find(
    item => item.neverPosted && item.hasScheduleControl && !isEntryScheduled(item),
  )

  return <>
    <header className="schedules-heading">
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
    </header>

    {error && <p className="notice error" role="alert">{error}</p>}

    <section className="panel schedule-models" aria-labelledby="post-schedule-templates-title">
      <div className="panel-head">
        <div>
          <h2 id="post-schedule-templates-title">Skipthegames Templates</h2>
          <p className="schedule-feedback">
            {entries.length
              ? `${todayNeverPostedCount} never posted today · ${neverPostedEntries.length} never posted total · ${entries.length} scanned`
              : 'Click "Scan templates" to load templates from Skipthegames in your browser.'}
          </p>
        </div>
        {entries.length > 0 && <span className="schedule-model-count">{filteredEntries.length} shown</span>}
      </div>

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
