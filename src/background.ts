import { clearAllExtensionStorage, store, errorMessage, hostPermission, storageResetEpoch, websiteAddressInText, websiteUrl, type Activity, type Website } from './data'
import { seedCastingProfiles } from './casting'
import { mediaStore } from './media'
import { answerFromSite, askRouter, interpret, isGreeting, type Destination, type Job, type Message } from './assistant/router'
import { isChatKey } from './assistant/localGateway'
import { executeJob, recoverAssistantRuns, submitPreparedDraft } from './assistant/runner'
import { chatCredentials, confirmsWorkflow, draftReference, initialChat, isCredentialMessage, isSubmissionStatusQuestion, pausedWorkflow, sessionKey, type ChatState, type ChatCommand, type JobRow, type SavedChat } from './assistant/session'
import { readSchedules, schedulePrefix, type Schedule } from './assistant/schedules'
import { registerModelScheduleAlarm } from './assistant/modelScheduleAlarm'
import { registerUtopiaSchedule } from './assistant/utopiaSchedule'
import { registerTemplateDailySchedule } from './assistant/templateDailySchedule'
import { suggestMessage } from './assistant/suggestions'
import { generateConversationTitle } from './assistant/conversationTitles'
import { readWebsite } from './assistant/websiteQuestion'
import { isTrystDashboardUrl, isTrystHomepageUrl, isTrystUrl, trystDashboardUrl } from './tryst'

chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })

chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage().catch(console.error)
})
registerModelScheduleAlarm()
registerUtopiaSchedule()
registerTemplateDailySchedule()

const trystRedirectsInFlight = new Set<number>()
const trystRecentRedirects = new Map<number, number>()
const trystRedirectCooldownMs = 3000

type TrystRedirectOutcome = 'redirected' | 'already-dashboard' | 'skipped' | 'failed'
export type TrystRedirectSummary = {
  matched: number
  redirected: number
  alreadyDashboard: number
  skipped: number
  failed: number
}

async function redirectTrystTabToDashboard(
  tabId: number,
  currentUrl: string,
  { homepageOnly = false, respectCooldown = false } = {},
): Promise<TrystRedirectOutcome> {
  if (isTrystDashboardUrl(currentUrl)) return 'already-dashboard'
  const matches = homepageOnly ? isTrystHomepageUrl(currentUrl) : isTrystUrl(currentUrl)
  if (!matches || trystRedirectsInFlight.has(tabId)) return 'skipped'
  if (respectCooldown) {
    const recentAt = trystRecentRedirects.get(tabId)
    if (recentAt && Date.now() - recentAt < trystRedirectCooldownMs) return 'skipped'
  }
  trystRedirectsInFlight.add(tabId)
  try {
    trystRecentRedirects.set(tabId, Date.now())
    await chrome.tabs.update(tabId, { url: trystDashboardUrl })
    return 'redirected'
  } catch (error) {
    trystRecentRedirects.delete(tabId)
    console.warn('Could not redirect Tryst tab', tabId, error)
    return 'failed'
  } finally {
    trystRedirectsInFlight.delete(tabId)
  }
}

async function redirectAllTrystTabs(tabIds?: unknown): Promise<TrystRedirectSummary> {
  const summary: TrystRedirectSummary = { matched: 0, redirected: 0, alreadyDashboard: 0, skipped: 0, failed: 0 }
  const allowedIds = Array.isArray(tabIds)
    ? new Set(tabIds.filter((id): id is number => typeof id === 'number' && Number.isInteger(id)))
    : undefined
  const tabs = await chrome.tabs.query({ windowType: 'normal' })
  const seen = new Set<number>()
  for (const tab of tabs) {
    if (tab.id === undefined || tab.incognito || seen.has(tab.id) || !isTrystUrl(tab.url)) continue
    if (allowedIds && !allowedIds.has(tab.id)) continue
    seen.add(tab.id)
    summary.matched++
    const outcome = await redirectTrystTabToDashboard(tab.id, tab.url!, { homepageOnly: false, respectCooldown: false })
    if (outcome === 'redirected') summary.redirected++
    else if (outcome === 'already-dashboard') summary.alreadyDashboard++
    else if (outcome === 'failed') summary.failed++
    else summary.skipped++
  }
  return summary
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading' && changeInfo.url && !isTrystHomepageUrl(changeInfo.url) && !isTrystDashboardUrl(changeInfo.url)) {
    trystRecentRedirects.delete(tabId)
    return
  }
  if (changeInfo.status === 'complete' && tab.url && isTrystHomepageUrl(tab.url)) {
    void redirectTrystTabToDashboard(tabId, tab.url, { homepageOnly: true, respectCooldown: true })
  }
})

chrome.tabs.onRemoved.addListener(tabId => {
  trystRedirectsInFlight.delete(tabId)
  trystRecentRedirects.delete(tabId)
})
let state: ChatState
let initializing: Promise<void> | undefined
let active: AbortController | undefined
let writes = Promise.resolve()
const titlesInProgress = new Set<string>()
let savedTitleWork: Promise<void> | undefined

function isChatSurface(sender?: chrome.runtime.MessageSender) {
  return sender?.id === chrome.runtime.id &&
    [chrome.runtime.getURL('popup.html'), chrome.runtime.getURL('index.html')].includes(sender.url?.split('#')[0] ?? '')
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'draft-completion' || !isChatSurface(port.sender)) return
  const controller = new AbortController()
  port.onDisconnect.addListener(() => controller.abort())
  port.onMessage.addListener(async (draft: unknown) => {
    if (typeof draft !== 'string' || draft.trim().length < 5 || draft.length > 600 || isChatKey(draft)) return
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
    try {
      const { templates, websites } = await store.read()
      const candidates = suggestMessage(draft, templates, websites)
      if (candidates.length < 2) return
      const result = await askRouter(
        'Rank the saved profile or website completions for this browser assistant draft. ' +
        'Return only JSON {"index":0} using the zero-based index of the best supplied candidate.',
        { draft, candidates }, signal,
      )
      const index = result.index
      if (!signal.aborted && typeof index === 'number' && Number.isInteger(index) && candidates[index]) port.postMessage(candidates[index])
    } catch { /* Local suggestions remain available when inference fails. */ }
  })
})

function appendMessage(message: Omit<Message, 'sentAt'>) {
  state.messages.push({ ...message, sentAt: new Date().toISOString() })
}

function redactLoginMessages(messages: Message[]) {
  return messages.map(message => message.role === 'user' && isCredentialMessage(message.content)
    ? { ...message, content: 'Login details provided.' } : message)
}

function persist() {
  const snapshot = structuredClone(state)
  const write = writes.then(async () => {
    await chrome.storage.session.set({ [sessionKey]: snapshot })
    await chrome.storage.local.set({ assistantMessages: snapshot.messages.slice(-40), assistantConversation: snapshot.conversation ?? null })
  })
  writes = write.catch(() => undefined)
  return write
}

async function savedConversations() {
  return (await chrome.storage.local.get('savedAssistantChats')).savedAssistantChats as SavedChat[] | undefined ?? []
}

async function nameConversation(id: string) {
  if (titlesInProgress.has(id)) return
  titlesInProgress.add(id)
  try {
    const chat = state.conversation?.id === id ? { ...state.conversation, messages: state.messages } : (await savedConversations()).find(item => item.id === id)
    if (!chat || chat.title || !chat.messages.some(message => message.role === 'user' && !isGreeting(message.content))) return
    const title = await generateConversationTitle(chat.messages, AbortSignal.timeout(90000))
    if (!title) return
    await navigator.locks.request('chat-history', async () => {
      if (state.conversation?.id === id) {
        if (!state.conversation.title) {
          state.conversation = { ...state.conversation, title }
          await persist()
        }
        return
      }
      const saved = await savedConversations()
      if (saved.some(item => item.id === id && !item.title)) {
        await chrome.storage.local.set({ savedAssistantChats: saved.map(item => item.id === id ? { ...item, title } : item) })
      }
    })
  } catch { /* Naming can be retried when the chat is used or reopened. */ }
  finally { titlesInProgress.delete(id) }
}

function nameExistingConversations() {
  if (state.conversation && !state.conversation.title) void nameConversation(state.conversation.id)
  savedTitleWork ??= savedConversations().then(async chats => {
    for (const chat of chats) if (!chat.title) await nameConversation(chat.id)
  }).catch(() => undefined).finally(() => { savedTitleWork = undefined })
}

async function initialize() {
  const saved = await chrome.storage.session.get(sessionKey)
  state = saved[sessionKey] as ChatState ?? structuredClone(initialChat)
  if (!saved[sessionKey]) {
    const { assistantMessages: history, assistantConversation } = await chrome.storage.local.get(['assistantMessages', 'assistantConversation'])
    if (Array.isArray(history)) state.messages = history
    if (assistantConversation) state.conversation = assistantConversation as ChatState['conversation']
    await persist()
  }
  if (state.messages.length && !state.conversation) {
    state.conversation = { id: crypto.randomUUID(), savedAt: new Date().toISOString() }
    await persist()
  }
  state.messages = redactLoginMessages(state.messages)
  const { savedAssistantChats } = await chrome.storage.local.get('savedAssistantChats') as { savedAssistantChats?: SavedChat[] }
  const { chatDraft } = await chrome.storage.session.get('chatDraft') as { chatDraft?: string }
  if (savedAssistantChats?.length) {
    const cleaned = savedAssistantChats.map(chat => ({ ...chat, messages: redactLoginMessages(chat.messages) }))
    if (JSON.stringify(cleaned) !== JSON.stringify(savedAssistantChats)) await chrome.storage.local.set({ savedAssistantChats: cleaned })
  }
  if (chatDraft && isCredentialMessage(chatDraft)) await chrome.storage.session.remove('chatDraft')
  await persist()
  await recoverAssistantRuns()
  if (state.phase !== 'idle') {
    for (const row of state.rows) {
      if (row.status === 'Queued') {
        Object.assign(row, { status: 'Stopped', note: 'This job had not started.', retryable: true })
      } else if (row.status === 'Running') {
        const key = 'activity:' + row.attemptId
        const entry = (await chrome.storage.local.get(key))[key] as Activity | undefined
        if (entry?.status === 'Completed') Object.assign(row, { status: 'Submitted', note: 'Submission confirmed by the website.', receipt: entry.receipt, retryable: false })
        else Object.assign(row, { status: 'Needs review', note: 'The browser interrupted this job. Check the website for its outcome.', retryable: false })
      }
    }
    appendMessage({ role: 'assistant', content: 'The browser interrupted the previous request. ' + state.rows.map(describe).join(' ') })
    state.phase = 'idle'
    await persist()
  }
}

function describe(row: JobRow) {
  return row.job.profile.name + ' · ' + row.job.destination.name + ' — ' + row.status + '. ' + row.note
}

const knownLoginForms: Record<string, string> = {
  'http://localhost:9403/login.html': 'http://localhost:9403/classified-ad-post.html',
  'http://localhost:9501/login.html': 'http://localhost:9501/member-directory-form.html',
  'http://localhost:9502/login.html': 'http://localhost:9502/performer-signup.html',
  'http://localhost:9503/login.html': 'http://localhost:9503/escort-ad-submit.html',
  'http://localhost:9601/login.html': 'http://localhost:9601/companion-onboarding.html',
  'http://localhost:9602/login.html': 'http://localhost:9602/talent-registration.html',
  'http://localhost:9603/login.html': 'http://localhost:9603/classified-profile.html',
}

function formForLogin(url: string, websites: Website[]) {
  if (!/(?:^|\/)(?:sign-?in|log-?in|auth)(?:\.(?:html?|php|aspx?))?(?:\/|$)/i.test(new URL(url).pathname)) return
  if (knownLoginForms[url]) return knownLoginForms[url]
  const matches = websites.filter(site => site.enabled && new URL(site.url).origin === new URL(url).origin &&
    !/(?:^|\/)(?:sign-?in|log-?in|auth)(?:\.(?:html?|php|aspx?))?(?:\/|$)/i.test(new URL(site.url).pathname))
  return matches.length === 1 ? matches[0].url : undefined
}

async function discoverFormForLogin(url: string, websites: Website[], signal: AbortSignal) {
  const saved = formForLogin(url, websites)
  if (saved) return saved
  if (!/(?:^|\/)(?:sign-?in|log-?in|auth)(?:\.(?:html?|php|aspx?))?(?:\/|$)/i.test(new URL(url).pathname) ||
    !await chrome.permissions.contains(hostPermission(url))) return
  try {
    const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) })
    if (!response.ok) return
    const html = (await response.text()).slice(0, 200000)
    for (const [, attributes] of html.matchAll(/<a\b([^>]*)>/gi)) {
      if (!/\bclass\s*=\s*["'][^"']*\bactive\b/i.test(attributes) &&
        !/\baria-current\s*=\s*["']page["']/i.test(attributes)) continue
      const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attributes)?.[1]
      if (!href) continue
      const candidate = websiteUrl(new URL(href, url).href)
      if (candidate.origin === new URL(url).origin && candidate.href !== url &&
        !/(?:^|\/)(?:sign-?in|log-?in|auth)(?:\.(?:html?|php|aspx?))?(?:\/|$)/i.test(candidate.pathname)) return candidate.href
    }
  } catch { signal.throwIfAborted() }
}

function postingDestination(job: Job, websites: Website[]): Job {
  const form = formForLogin(job.destination.url, websites)
  if (!form) return job
  const saved = websites.find(site => site.enabled && site.url === form)
  return {
    ...job, destination: saved
      ? { name: saved.name, url: saved.url, savedId: saved.id }
      : { name: new URL(form).host + new URL(form).pathname, url: form }
  }
}

async function resolvePostingDestination(job: Job, websites: Website[], signal: AbortSignal): Promise<Job> {
  const direct = postingDestination(job, websites)
  if (direct !== job) return direct
  const form = await discoverFormForLogin(job.destination.url, websites, signal)
  if (!form) return job
  const saved = websites.find(site => site.enabled && site.url === form)
  return {
    ...job, destination: saved
      ? { name: saved.name, url: saved.url, savedId: saved.id }
      : { name: new URL(form).host + new URL(form).pathname, url: form }
  }
}

async function pendingLoginRequest(messages: Message[], websites: Website[], signal: AbortSignal) {
  for (const message of [...messages].reverse()) {
    if (message.role !== 'user' || message.content === 'Login details provided.') continue
    if (!/\b(?:submit|upload|post|publish)\b/i.test(message.content)) return
    for (const match of message.content.matchAll(websiteAddressInText)) {
      let login: string
      try { login = websiteUrl(match[0].replace(/[),.;\]}]+$/, '')).href } catch { continue }
      const form = await discoverFormForLogin(login, websites, signal)
      if (form) return { form, request: message.content.replace(match[0], form) }
    }
  }
}

function submissionStatus() {
  if (state.plan.length) {
    const profiles = [...new Set(state.plan.map(job => job.profile.name))]
    return `The workflow for ${profiles.join(', ')} is awaiting approval. Select Run workflow to start it.`
  }
  if (state.draftSubmission) {
    return `The draft for ${state.draftSubmission.profile} is awaiting approval. Select Submit form to send it.`
  }
  if (state.rows.length) return state.rows.map(describe).join('\n')

  let lastResult = state.messages.length - 1
  while (lastResult >= 0 && !state.messages[lastResult].jobId) lastResult--
  if (lastResult < 0) return 'No submission has been confirmed in this chat.'
  let firstResult = lastResult
  while (firstResult > 0 && state.messages[firstResult - 1].jobId) firstResult--
  const results = new Map(state.messages.slice(firstResult, lastResult + 1).map(message => [message.jobId, message.content]))
  return [...results.values()].join('\n')
}

async function closeTemporaryTab(row: JobRow) {
  if (!row.tabId || row.viewed) return
  const tab = await chrome.tabs.get(row.tabId).catch(() => undefined)
  if (!row.viewed && tab?.id && !tab.active && tab.url && new URL(tab.url).origin === new URL(row.job.destination.url).origin) {
    await chrome.tabs.remove(tab.id).catch(() => undefined)
  }
}

async function rememberJob(job: Job): Promise<Job> {
  const normalized = postingDestination(job, (await store.read()).websites)
  const site = await store.rememberWebsite(normalized.destination)
  return { ...normalized, destination: { name: site.name, url: site.url, savedId: site.id } }
}

function queueRows(jobs: Job[]): JobRow[] {
  return jobs.map(job => ({ id: crypto.randomUUID(), job, status: 'Queued', note: '', retryable: false }))
}

async function additionalProfiles(text: string, destination: Destination) {
  const request = /\b(?:and\s+)?(?:also\s+)?(?:upload|submit|post|publish)\s+([^\r\n.!?]+)/i.exec(text)
  if (!request) return { jobs: [] as Job[], note: '' }
  const names = request[1].replace(/\s+(?:to|on|into|at)\s+.+$/i, '').split(/,\s*(?:and\s+)?|\s+and\s+/i)
    .map(value => value.trim().replace(/^(?:the|my)\s+/i, '').replace(/(?:['’]s)?\s+profiles?$/i, '').trim()).filter(Boolean)
  if (!names.length || /(?:https?:\/\/|localhost:|127\.0\.0\.1:)/i.test(request[1])) return { jobs: [] as Job[], note: 'Send the additional upload as a separate request with its destination.' }
  const { templates } = await store.read()
  const jobs: Job[] = []
  for (const name of names) {
    const normalized = name.toLowerCase()
    const matches = templates.filter(profile => profile.name.toLowerCase() === normalized || profile.name.toLowerCase().split(' ')[0] === normalized)
    if (matches.length !== 1) return { jobs: [] as Job[], note: 'I could not identify the additional profile. Send its saved full name in a separate request.' }
    if (state.rows.some(row => row.job.profile.id === matches[0].id && row.job.destination.url === destination.url) ||
      jobs.some(job => job.profile.id === matches[0].id)) continue
    jobs.push({ profile: matches[0], destination, instructions: '', submit: true, details: [] })
  }
  return { jobs, note: jobs.length ? ' Also uploading ' + jobs.map(job => job.profile.name).join(', ') + ' to the same website.' : ' The requested profile is already in this workflow.' }
}

async function answerWebsiteQuestion(site: Destination, signal: AbortSignal) {
  const { templates, websites } = await store.read()
  if (websites.some(website => website.url === site.url && !website.enabled) ||
    (site.savedId && !websites.some(website => website.id === site.savedId && website.url === site.url && website.enabled))) {
    throw new Error('The selected website is disabled or its configuration changed.')
  }
  const content = await readWebsite(site.url, signal)
  signal.throwIfAborted()
  const result = await answerFromSite(state.messages, templates, websites, site, content, signal)
  signal.throwIfAborted()
  appendMessage({ role: 'assistant', content: result.reply, links: result.links })
}

async function runScheduled(name: string) {
  await navigator.locks.request('scheduled-workflows', async () => {
    const schedule = (await chrome.storage.local.get(name))[name] as Schedule | undefined
    if (schedule?.status !== 'pending') return
    const save = () => chrome.storage.local.set({ [name]: schedule })
    schedule.status = 'running'
    schedule.results = []
    await save()
    try {
      const media = await mediaStore.list()
      for (const job of schedule.jobs) {
        const result = await executeJob(crypto.randomUUID(), job, media, new AbortController().signal, () => { })
        schedule.results.push(job.profile.name + ' · ' + job.destination.name + ' — ' + result.text)
        if (result.status === 'Sign-in required') {
          schedule.status = 'needs review'
          break
        }
        await save()
        if ('receipt' in result && result.receipt && result.tabId) {
          await closeTemporaryTab({ id: schedule.id, job, tabId: result.tabId, status: 'Submitted', note: '', retryable: false })
        }
      }
      if (schedule.status === 'running') schedule.status = 'finished'
    } catch (error) {
      schedule.status = 'needs review'
      schedule.results.push(errorMessage(error))
    }
    await save()
  })
}

async function restoreScheduleAlarms() {
  await navigator.locks.request('scheduled-workflows', { ifAvailable: true }, async lock => {
    if (!lock) return
    for (const schedule of await readSchedules()) {
      const name = schedulePrefix + schedule.id
      if (schedule.status === 'running') {
        await chrome.storage.local.set({ [name]: { ...schedule, status: 'needs review' } })
      } else if (schedule.status === 'pending' && !await chrome.alarms.get(name)) {
        await chrome.alarms.create(name, { when: Math.max(schedule.when, Date.now() + 1000) })
      }
    }
  })
}

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name.startsWith(schedulePrefix)) void runScheduled(alarm.name).catch(console.error)
})
chrome.runtime.onStartup.addListener(() => void restoreScheduleAlarms().catch(console.error))
chrome.runtime.onInstalled.addListener(details => {
  void (async () => {
    if (details.reason === 'update') {
      const saved = await chrome.storage.local.get('storageResetEpoch')
      if (saved.storageResetEpoch !== storageResetEpoch) {
        await clearAllExtensionStorage()
        await chrome.storage.local.set({ storageResetEpoch })
        state = structuredClone(initialChat)
        initializing = undefined
      }
    }
    await restoreScheduleAlarms()
  })().catch(console.error)
})

chrome.tabs.onActivated.addListener(({ tabId }) => {
  const row = state?.rows.find(item => item.tabId === tabId && !item.viewed)
  if (row) {
    row.viewed = true
    void persist().catch(console.error)
  }
})

async function runRows(rows: JobRow[], signal: AbortSignal) {
  const media = await mediaStore.list()
  for (const row of rows) {
    signal.throwIfAborted()
    try { row.job = await rememberJob(row.job) }
    catch (error) {
      Object.assign(row, { status: 'Failed', note: errorMessage(error), retryable: false })
      appendMessage({ role: 'assistant', content: describe(row), jobId: row.id })
      await persist()
      continue
    }
    const resuming = row.status === 'Sign-in required'
    const resumeTabId = resuming ? row.tabId : undefined
    row.status = 'Running'
    row.note = 'Opening the website…'
    row.attemptId = (resuming ? row.attemptId : undefined) ?? crypto.randomUUID()
    await persist()
    const result = await executeJob(row.attemptId, row.job, media, signal, (note, tabId) => {
      row.note = note
      if (tabId !== undefined) row.tabId = tabId
      void persist().catch(console.error)
    }, state.conversation?.id, resumeTabId)
    Object.assign(row, { status: result.status, note: result.text, retryable: result.retryable, tabId: result.tabId, receipt: 'receipt' in result ? result.receipt : undefined })
    appendMessage({ role: 'assistant', content: describe(row), jobId: row.id })
    if (result.status === 'Sign-in required') return
    await persist()
    if (row.receipt || (row.retryable && result.status !== 'Needs review')) await closeTemporaryTab(row)
  }
}

async function offerDraftSubmission(conversationId: string, reference: string, signal: AbortSignal) {
  const { activity } = await store.read()
  signal.throwIfAborted()
  const latestByDestination = new Map<string, Activity>()
  for (const entry of activity.sort((a, b) => a.started.localeCompare(b.started))) {
    const draft = entry.draft
    if (draft?.conversationId === conversationId) latestByDestination.set(draft.profileId + ' ' + draft.destinationUrl, entry)
  }
  const candidates = [...latestByDestination.values()].filter(entry => !reference ||
    [entry.draft?.profileId, entry.template.toLowerCase(), entry.template.toLowerCase().split(' ')[0]].includes(reference))
  const recent = candidates.filter(entry => state.rows.some(row => row.attemptId === entry.id))
  const matches = !reference && recent.length ? recent : candidates
  if (matches.length !== 1) {
    const content = matches.length > 1
      ? 'There are multiple matching drafts in this chat. Use Open filled form to review and submit the intended tab.'
      : 'There is no matching filled form linked to this chat. Run the fill workflow to prepare a new draft.'
    appendMessage({ role: 'assistant', content })
    return
  }
  const entry = matches[0]
  if (entry.status === 'Completed' || entry.error || entry.assistantRunning) {
    appendMessage({
      role: 'assistant', content: entry.status === 'Completed'
        ? 'The form for ' + entry.template + ' was already submitted and confirmed by the website.'
        : 'A submission may already have been attempted. Check the original website tab for its outcome.'
    })
    return
  }
  const draft = entry.draft!
  state.draftSubmission = { id: entry.id, profile: entry.template, url: draft.url, filenameOnly: Boolean(draft.action.filenameOnly && entry.attachedImages) }
  appendMessage({ role: 'assistant', content: 'An open draft is linked to ' + entry.template + '. Review it below before submitting.' })
}

async function perform(work: (signal: AbortSignal) => Promise<void>, controller: AbortController, conversationToName?: string) {
  try {
    await work(controller.signal)
  } catch (error) {
    const note = controller.signal.aborted ? 'Stopped.' : errorMessage(error)
    appendMessage({ role: 'assistant', content: note })
    for (const row of state.rows) {
      if (row.status === 'Queued') Object.assign(row, { status: 'Stopped', note: 'This job had not started.', retryable: true })
      if (row.status === 'Running') Object.assign(row, { status: 'Needs review', note: 'Check the website for the result. ' + note, retryable: false })
    }
  } finally {
    active = undefined
    state.phase = 'idle'
    await persist()
    if (conversationToName && !controller.signal.aborted) void nameConversation(conversationToName)
  }
}

async function handle(request: ChatCommand) {
  initializing ??= initialize().catch(error => { initializing = undefined; throw error })
  await initializing
  if (request.action === 'init') {
    await store.seed()
    await seedCastingProfiles()
    await restoreScheduleAlarms()
    nameExistingConversations()
    return
  }
  if (request.action === 'stop') { active?.abort(); return }
  if (request.action === 'cancel-schedule') {
    await navigator.locks.request('scheduled-workflows', async () => {
      const name = schedulePrefix + request.id
      const schedule = (await chrome.storage.local.get(name))[name] as Schedule | undefined
      if (schedule?.status !== 'pending') throw new Error('Only pending schedules can be canceled.')
      await chrome.storage.local.remove(name)
      await chrome.alarms.clear(name)
    })
    return
  }
  if (request.action === 'view') {
    const row = state.rows.find(item => item.id === request.id)
    if (!row) throw new Error('This job is no longer selected.')
    row.viewed = true
    const tab = row.tabId ? await chrome.tabs.get(row.tabId).catch(() => undefined) : undefined
    if (tab?.id && tab.url && new URL(tab.url).origin === new URL(row.job.destination.url).origin) {
      await chrome.tabs.update(tab.id, { active: true })
      await chrome.windows.update(tab.windowId, { focused: true })
    } else if (row.receipt) {
      throw new Error('The original confirmation tab is closed. The recorded receipt is shown below.')
    } else {
      const opened = await chrome.tabs.create({ url: row.job.destination.url })
      if (row.status !== 'Running' && row.status !== 'Queued') row.tabId = opened.id
    }
    await persist()
    return
  }
  if (active) throw new Error('The assistant is already working.')
  if (request.action === 'cancel-plan') {
    if (state.planId === request.id) {
      state.plan = []
      state.planId = ''
      await persist()
    }
    return
  }
  if (request.action === 'cancel-draft-submission') {
    if (state.draftSubmission?.id === request.id) {
      state.draftSubmission = undefined
      await persist()
    }
    return
  }
  if (request.action === 'schedule') {
    await navigator.locks.request('schedule-approval', async () => {
      if (active || state.planId !== request.id || !state.plan.length) throw new Error('Review the current workflow before scheduling it.')
      if (!Array.isArray(request.times) || !request.times.length || new Set(request.times).size !== request.times.length ||
        request.times.some(time => !Number.isFinite(time) || time <= Date.now())) throw new Error('Choose distinct dates and times in the future.')
      const jobs = state.plan
      const origins = [...new Set(jobs.map(job => hostPermission(job.destination.url).origins[0]))]
      if (!await chrome.permissions.contains({ origins })) throw new Error('Chrome needs access to the selected websites.')
      const scheduledJobs = await Promise.all(jobs.map(rememberJob))
      if (active || state.planId !== request.id) throw new Error('The workflow changed before it could be scheduled.')
      const entries = request.times.map(when => ({ id: crypto.randomUUID(), when, jobs: scheduledJobs, status: 'pending' } satisfies Schedule))
      state.planId = ''
      try {
        for (const entry of entries) await chrome.alarms.create(schedulePrefix + entry.id, { when: entry.when })
        await chrome.storage.local.set(Object.fromEntries(entries.map(entry => [schedulePrefix + entry.id, entry])))
      } catch (error) {
        await Promise.allSettled(entries.map(entry => chrome.alarms.clear(schedulePrefix + entry.id)))
        if (!state.planId && state.plan === jobs) state.planId = request.id
        throw error
      }
      if (state.plan !== jobs) return
      state.plan = []
      appendMessage({ role: 'assistant', content: 'Scheduled ' + entries.length + (entries.length === 1 ? ' run.' : ' runs.') })
      await persist()
    })
    return
  }
  if (request.action === 'new-chat' || request.action === 'restore-chat' || request.action === 'delete-chat') {
    await navigator.locks.request('chat-history', async () => {
      if (active) throw new Error('The assistant is already working.')
      const data = await chrome.storage.local.get(['savedAssistantChats', 'assistantChatStartedAt'])
      const history = (data.savedAssistantChats ?? []) as SavedChat[]
      if (request.action === 'delete-chat' && request.id !== 'current') {
        await chrome.storage.local.set({ savedAssistantChats: history.filter(chat => chat.id !== request.id) })
        return
      }
      const restored = request.action === 'restore-chat' ? history.find(chat => chat.id === request.id) : undefined
      if (request.action === 'restore-chat' && !restored) throw new Error('This chat is no longer available.')
      const remaining = history.filter(chat => chat.id !== restored?.id)
      if (state.messages.length && request.action !== 'delete-chat') remaining.unshift({
        ...(state.conversation ?? { id: crypto.randomUUID(), savedAt: new Date().toISOString() }),
        startedAt: typeof data.assistantChatStartedAt === 'string' ? data.assistantChatStartedAt : undefined, messages: state.messages.slice(-40)
      })
      state = {
        ...structuredClone(initialChat), messages: restored?.messages ?? [],
        conversation: restored && { id: restored.id, savedAt: restored.savedAt, title: restored.title }
      }
      await chrome.storage.local.set({ savedAssistantChats: remaining, assistantChatStartedAt: restored ? restored.startedAt ?? '' : new Date().toISOString() })
      await chrome.storage.session.remove('chatDraft')
      await persist()
      if (restored && !restored.title) void nameConversation(restored.id)
    })
    return
  }
  const controller = new AbortController()
  let work: (signal: AbortSignal) => Promise<void>
  const pausedRow = state.rows.find(row => row.status === 'Sign-in required')
  const saveLoginAndResume = async (row: JobRow, username: string, password: string, followUpText = '') => {
    const site = row.job.destination
    if (!site.savedId) throw new Error('The paused website is no longer saved. Start a new workflow.')
    await store.saveCredential({ id: site.savedId, url: site.url }, username, password)
    const followUp = await additionalProfiles(followUpText, site)
    if (followUp.jobs.length) state.rows.push(...queueRows(followUp.jobs))
    await chrome.storage.session.remove('chatDraft')
    appendMessage({ role: 'user', content: 'Saved login details for ' + site.name + (followUp.jobs.length ? ' and requested ' + followUp.jobs.map(job => job.profile.name).join(', ') + '.' : '.') })
    appendMessage({ role: 'assistant', content: 'Login saved for ' + site.name + '. Resuming the approved workflow.' + followUp.note })
    state.phase = 'running'
    work = signal => runRows(pausedWorkflow(state.rows, row.id), signal)
  }
  if (request.action === 'save-credentials') {
    const row = state.rows.find(item => item.id === request.id && item.status === 'Sign-in required')
    if (!row) throw new Error('There is no paused sign-in for this website.')
    await saveLoginAndResume(row, request.username, request.password)
  } else if (request.action === 'send') {
    const text = request.text.trim()
    if (!text || isChatKey(text)) throw new Error('Enter messages in chat and manage API keys in the provider settings.')
    state.conversation ??= { id: crypto.randomUUID(), savedAt: new Date().toISOString() }
    const conversationId = state.conversation.id
    if (isCredentialMessage(text)) {
      const credentials = chatCredentials(text)
      if (pausedRow && credentials) await saveLoginAndResume(pausedRow, credentials.username, credentials.password, text)
      else {
        await chrome.storage.session.remove('chatDraft')
        appendMessage({ role: 'user', content: 'Login details provided.' })
        const { websites } = await store.read()
        const pending = !pausedRow && credentials ? await pendingLoginRequest(state.messages.slice(0, -1), websites, controller.signal) : undefined
        if (pending && credentials) {
          state.phase = 'planning'
          work = async signal => {
            await store.seed()
            await seedCastingProfiles()
            const site = await store.rememberWebsite({ url: pending.form, name: new URL(pending.form).host + new URL(pending.form).pathname })
            await store.saveCredential(site, credentials.username, credentials.password)
            const { templates, websites: savedSites } = await store.read()
            const result = await interpret([{ role: 'user', content: pending.request }], templates, savedSites, signal)
            signal.throwIfAborted()
            state.plan = await Promise.all(result.jobs.map(job => resolvePostingDestination(job, savedSites, signal)))
            const extra = await additionalProfiles(text, { name: site.name, url: site.url, savedId: site.id })
            state.plan.push(...extra.jobs.filter(job => !state.plan.some(existing => existing.profile.id === job.profile.id && existing.destination.url === job.destination.url)))
            state.planId = crypto.randomUUID()
            appendMessage({ role: 'assistant', content: 'Login saved for ' + site.name + '. ' + result.reply + extra.note })
          }
        } else {
          appendMessage({
            role: 'assistant', content: pausedRow
              ? 'Enter the login on separate lines as Email: your address and Password: your password.'
              : credentials ? 'No upload is waiting for sign-in. Save this login in Website Master after selecting its website.'
                : 'Enter the login on separate lines as Email: your address and Password: your password.'
          })
          await persist()
          return
        }
      }
    } else {
      const reference = draftReference(text)
      appendMessage({ role: 'user', content: text })
      if (isSubmissionStatusQuestion(text)) {
        appendMessage({ role: 'assistant', content: submissionStatus() })
        await persist()
        return
      }
      if (state.planId && state.plan.length && confirmsWorkflow(text)) {
        appendMessage({ role: 'assistant', content: 'Your workflow is ready. Choose Run workflow or Schedule.' })
        await persist()
        return
      }
      if (reference === undefined) state.rows = []
      state.plan = []
      state.planId = ''
      state.draftSubmission = undefined
      state.websiteQuestion = undefined
      state.phase = 'planning'
      work = async signal => {
        if (reference !== undefined) return offerDraftSubmission(conversationId, reference, signal)
        await store.seed()
        await seedCastingProfiles()
        const { templates, websites, activity } = await store.read()
        const { assistantChatStartedAt } = await chrome.storage.local.get('assistantChatStartedAt')
        const lastSubmission = activity.filter(entry => entry.receipt && entry.destinationUrl &&
          (typeof assistantChatStartedAt !== 'string' || entry.started >= assistantChatStartedAt))
          .sort((a, b) => b.receipt!.confirmedAt.localeCompare(a.receipt!.confirmedAt))[0]
        const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
        const result = await interpret(state.messages.slice(-40), templates, websites, signal, lastSubmission?.destinationUrl, activeTab?.url)
        signal.throwIfAborted()
        if (result.readSite) {
          const site = result.readSite
          if (await chrome.permissions.contains(hostPermission(site.url))) return answerWebsiteQuestion(site, signal)
          state.websiteQuestion = { id: crypto.randomUUID(), site }
          appendMessage({ role: 'assistant', content: `Allow access to ${site.name} so I can read the page and answer your question.` })
          return
        }
        const jobs = await Promise.all(result.jobs.map(job => resolvePostingDestination(job, websites, signal)))
        const loginTarget = jobs.find(job => /(?:^|\/)(?:sign-?in|log-?in|auth)(?:\.(?:html?|php|aspx?))?(?:\/|$)/i.test(new URL(job.destination.url).pathname))
        appendMessage({
          role: 'assistant', content: loginTarget
            ? 'That URL is a sign-in page. Save the page where you want the profile posted in Website Master, then ask me to upload it there.'
            : result.reply, links: loginTarget ? [] : result.links,
          awaitingProfileFor: result.awaitingProfileFor, catalogTopic: result.catalogTopic
        })
        state.plan = loginTarget ? [] : jobs
        state.planId = crypto.randomUUID()
      }
    }
  } else if (request.action === 'read-website') {
    const question = state.websiteQuestion
    if (!question || question.id !== request.id) throw new Error('Ask your website question again.')
    state.websiteQuestion = undefined
    state.phase = 'planning'
    work = signal => answerWebsiteQuestion(question.site, signal)
  } else if (request.action === 'submit-draft') {
    const selection = state.draftSubmission
    const conversationId = state.conversation?.id
    if (!selection || selection.id !== request.id || !conversationId) throw new Error('Review the open draft before submitting it.')
    state.draftSubmission = undefined
    state.phase = 'running'
    const row = state.rows.find(item => item.attemptId === selection.id)
    if (row) Object.assign(row, { status: 'Running', note: 'Submitting the filled form…' })
    work = async signal => {
      const result = await submitPreparedDraft(selection.id, conversationId, signal, () => {
        if (row) row.note = 'Waiting for the website to confirm…'
        void persist().catch(console.error)
      })
      if (row) {
        if (result.receipt) row.job = { ...row.job, submit: true }
        Object.assign(row, { status: result.status, note: result.text, receipt: result.receipt, retryable: false })
      }
      appendMessage({ role: 'assistant', content: row ? describe(row) : selection.profile + ' — ' + result.text, jobId: row?.id ?? selection.id })
    }
  } else if (request.action === 'run' || request.action === 'retry' || request.action === 'resume') {
    let rows: JobRow[]
    if (request.action === 'run') {
      if (!state.plan.length || request.id !== state.planId) throw new Error('This plan has changed. Review the current plan.')
      rows = queueRows(state.plan)
      state.rows = rows
    } else {
      if (state.plan.length) throw new Error('A newer workflow is waiting for approval.')
      if (request.action === 'resume') {
        rows = pausedWorkflow(state.rows, request.id)
        if (!rows.length) throw new Error('This workflow is no longer waiting for sign-in.')
      } else {
        const row = state.rows.find(item => item.id === request.id && item.retryable)
        if (!row) throw new Error('This job cannot be retried.')
        Object.assign(row, { status: 'Queued', note: '', retryable: false, tabId: undefined, viewed: false })
        rows = [row]
      }
    }
    state.plan = []
    state.planId = ''
    state.phase = 'running'
    work = async signal => {
      const origins = [...new Set(rows.map(row => hostPermission(row.job.destination.url).origins[0]))]
      if (!await chrome.permissions.contains({ origins })) throw new Error('Chrome needs access to the selected websites.')
      await runRows(rows, signal)
    }
  } else { throw new Error('Unknown assistant command.') }
  active = controller
  void perform(async signal => { await persist(); await work(signal) }, controller,
    request.action === 'send' ? state.conversation?.id : undefined).catch(console.error)
}

chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (request?.channel === 'tryst' && request?.action === 'redirect-tabs' && isChatSurface(sender)) {
    redirectAllTrystTabs(request.tabIds).then(
      summary => respond({ ok: true, summary }),
      error => respond({ ok: false, error: errorMessage(error) }),
    )
    return true
  }
  if (request?.channel === 'reset-storage' && isChatSurface(sender)) {
    void (async () => {
      active?.abort()
      await clearAllExtensionStorage()
      await chrome.storage.local.set({ storageResetEpoch })
      state = structuredClone(initialChat)
      initializing = undefined
    })().then(() => respond({ ok: true }), error => respond({ ok: false, error: errorMessage(error) }))
    return true
  }
  if (request?.channel !== 'assistant' || !isChatSurface(sender)) return
  handle(request).then(() => respond({ ok: true }), error => respond({ ok: false, error: errorMessage(error) }))
  return true
})
