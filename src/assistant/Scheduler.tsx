import { useEffect, useState, type FormEvent } from 'react'
import { errorMessage, hostPermission } from '../data'
import type { Job } from './router'
import { command } from './session'
import { readSchedules, requestedTimes, schedulePrefix, type Schedule } from './schedules'

export function useSchedules() {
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
    const next = schedules.find(item => item.status === 'pending' && item.when > now)
    if (!next) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, Math.min(next.when - Date.now(), 2147483647)))
    return () => window.clearTimeout(timer)
  }, [schedules, now])
  return schedules.filter(item => item.status === 'running' || (item.status === 'pending' && item.when > Math.max(now, Date.now())))
}

export function ScheduleList({ onError }: { onError: (message: string) => void }) {
  const schedules = useSchedules()
  return <section className="panel schedule-list" aria-label="Upcoming schedules">
    <div className="panel-head"><h2>Upcoming schedules</h2></div>
    {schedules.length ? <ul>{schedules.map(item => <li className="schedule-entry" key={item.id}>
      <div className="schedule-entry-head">
        <time dateTime={new Date(item.when).toISOString()}>{new Date(item.when).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
        <span className={'badge' + (item.status === 'running' ? ' running' : '')}>{item.status === 'running' ? 'Running' : 'Scheduled'}</span>
      </div>
      <ul className="schedule-jobs">{item.jobs.map(job => <li key={job.profile.id + job.destination.url}><strong>{job.profile.name}</strong><span>{job.destination.name}</span></li>)}</ul>
      {item.status === 'pending' && <button className="button secondary small" onClick={() => void command({ action: 'cancel-schedule', id: item.id }).catch(e => onError(errorMessage(e)))}>Cancel schedule</button>}
    </li>)}</ul> : <p className="empty">No upcoming workflows scheduled.</p>}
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
