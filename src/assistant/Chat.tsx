import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, CalendarClock, Check, Clipboard, ExternalLink, History, Plus, Settings2, Trash2, X } from 'lucide-react'
import { errorMessage, hostPermission, store, websiteAddressInText, websiteUrl, type Template, type Website } from '../data'
import { suggestMessage } from './suggestions'
import { ScheduleForm, ScheduleList } from './Scheduler'
import { configuredAiProvider, routerOrigin, type Job, type Message } from './router'
import { command, draftReference, initialChat, isCredentialMessage, isSubmissionStatusQuestion, pausedWorkflow, sessionKey, type ChatState, type SavedChat } from './session'
import { CreateEntry, type EntryKind } from './CreateEntry'
import { gatewayBase, isChatKey } from './localGateway'
import { ollamaModel, ollamaOrigin } from './ollama'
import { remoteGateway } from './remoteGateway'
import { ExecutionStatusBar } from './ExecutionStatusBar'

const messageTimeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', hour12: true })

function MessageTime({ sentAt }: { sentAt: string }) {
  const time = new Date(sentAt)
  if (!Number.isFinite(time.getTime())) return null
  return <time className="message-time" dateTime={sentAt}>{messageTimeFormat.format(time)}</time>
}

function CopyMessageButton({ text, onError }: { text: string; onError: (message: string) => void }) {
  const [copiedAt, setCopiedAt] = useState<number>()
  const copied = copiedAt !== undefined
  useEffect(() => {
    if (copiedAt === undefined) return
    const timeout = window.setTimeout(() => setCopiedAt(undefined), 1800)
    return () => window.clearTimeout(timeout)
  }, [copiedAt])

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedAt(performance.now())
    } catch (error) {
      setCopiedAt(undefined)
      onError(errorMessage(error))
    }
  }

  const label = copied ? 'Message copied' : 'Copy message'
  return <button className="message-copy" type="button" aria-label={label} title={label} onClick={() => void copy()}>
    {copied ? <Check size={13} aria-hidden="true" /> : <Clipboard size={13} aria-hidden="true" />}
  </button>
}

function fitComposer(textarea: HTMLTextAreaElement) {
  textarea.style.height = 'auto'
  textarea.style.height = textarea.scrollHeight + 'px'
}

function WorkingStatus({ workflow, text }: { workflow?: string; text: string }) {
  return <p className="chat-working" role="status">
    <span className="chat-loading-dots" aria-hidden="true"><i /><i /><i /></span>
    {workflow && <strong className="chat-working-workflow">{workflow}</strong>}
    <span>{text}</span>
  </p>
}

function AssistantReply({ content, catalogTopic }: Pick<Message, 'content' | 'catalogTopic'>) {
  type Block = { kind: 'paragraph' | 'ordered' | 'unordered'; lines: string[]; start?: number }
  const blocks: Block[] = []
  let block: Block | undefined
  for (const line of content.split(/\r?\n/)) {
    if (!line.trim()) {
      block = undefined
      continue
    }
    const entry = /^\s*(?:(\d+)[.)]|[-*])\s+(.+)$/.exec(line)
    const kind = entry ? entry[1] ? 'ordered' : 'unordered' : 'paragraph'
    if (!block || block.kind !== kind) {
      block = { kind, lines: [], start: entry?.[1] ? Number(entry[1]) : undefined }
      blocks.push(block)
    }
    block.lines.push(entry?.[2] ?? line)
  }

  return <div className="message-content">{blocks.map(({ kind, lines, start }, index) => {
    if (kind === 'paragraph') return <p key={index}>{lines.join('\n')}</p>
    const List = kind === 'ordered' ? 'ol' : 'ul'
    return <List key={index} start={start}>{lines.map((line, index) => {
      const website = catalogTopic === 'websites' && /^(.+) — (https?:\/\/\S+)( \(disabled\))?$/.exec(line)
      if (!website) return <li key={index}>{line}</li>
      const [, name, url, disabled] = website
      return <li key={index} className="message-website">
        {name !== url && name !== url.replace(/^https?:\/\//, '') && <span>{name}</span>}
        <small>{url}{disabled}</small>
      </li>
    })}</List>
  })}</div>
}

export function RouterSettings({ notify }: { notify: (text: string, error?: boolean) => void }) {
  const [key, setKey] = useState('')
  const [stored, setStored] = useState(false)
  const [provider, setProvider] = useState<ReturnType<typeof configuredAiProvider>>('ollama')
  const [remoteBase, setRemoteBase] = useState('')
  const [remoteKey, setRemoteKey] = useState('')
  const [remoteStored, setRemoteStored] = useState(false)
  useEffect(() => {
    void chrome.storage.local.get(['aiProvider', 'remoteGatewayBase']).then(data => {
      setProvider(configuredAiProvider(data.aiProvider))
      if (typeof data.remoteGatewayBase === 'string') setRemoteBase(data.remoteGatewayBase)
    })
    void chrome.storage.session.get('remoteConnection').then(data => setRemoteStored(Boolean(data.remoteConnection)))
  }, [])
  useEffect(() => { void chrome.storage.session.get('routerKey').then(data => setStored(Boolean(data.routerKey))) }, [])
  async function save(event: FormEvent) {
    event.preventDefault()
    try {
      if (!(await chrome.permissions.request({ origins: [routerOrigin] }))) throw new Error('Chrome access to OpenRouter is required for AI requests.')
      await chrome.storage.session.set({ routerKey: key.trim() })
      setStored(true)
      setKey('')
      notify('OpenRouter key saved for this browser session.')
    } catch (error) { notify(errorMessage(error), true) }
  }
  async function saveRemote(event: FormEvent) {
    event.preventDefault()
    if (!remoteKey.trim()) return
    try {
      const { base, origin } = remoteGateway(remoteBase)
      if (!await chrome.permissions.request({ origins: [origin] })) throw new Error('Chrome access to the remote gateway is required.')
      await chrome.storage.session.set({ remoteConnection: { base, key: remoteKey.trim() } })
      await chrome.storage.local.set({ remoteGatewayBase: base, aiProvider: 'remote' })
      setRemoteBase(base)
      setRemoteStored(true)
      setRemoteKey('')
      notify('Remote FreeLLMAPI connection saved for this browser session.')
    } catch (error) { notify(errorMessage(error), true) }
  }
  return <section className="panel router-settings"><div className="panel-head"><h2>AI connection</h2></div>
    <div className="editor-body"><label>AI provider<select value={provider} onChange={async e => {
      const next = configuredAiProvider(e.target.value)
      try { await chrome.storage.local.set({ aiProvider: next }); setProvider(next) }
      catch (error) { notify(errorMessage(error), true) }
    }}><option value="ollama">Ollama</option><option value="local">FreeLLMAPI on this PC</option><option value="remote">Remote FreeLLMAPI</option><option value="openrouter">OpenRouter</option></select></label></div>
    {provider === 'ollama' ? <div className="editor-body grid gap-3"><p>{ollamaOrigin}</p>
      <p>Model {ollamaModel}. Ollama receives chat and the profile and page details used by the assistant.</p></div> :
    provider === 'local' ? <div className="editor-body grid gap-3"><p>{gatewayBase}</p>
      <p>The Windows connector uses the installed gateway key. FreeLLMAPI sends chat and selected profile details to an available model. Photos go directly to the selected website.</p>
      <a className="button secondary" href="http://127.0.0.1:3001/" target="_blank" rel="noreferrer">Open FreeLLMAPI dashboard</a></div> : provider === 'remote' ?
    <form onSubmit={saveRemote} className="editor-body grid gap-3">
      <label>Remote API URL<input type="url" required value={remoteBase} onChange={event => setRemoteBase(event.target.value)} /></label>
      <label>FreeLLMAPI unified key<input type="password" required autoComplete="off" spellCheck={false} value={remoteKey} onChange={event => setRemoteKey(event.target.value)} /></label>
      <div className="flex flex-wrap gap-2"><button className="button primary" disabled={!remoteKey.trim()}>Save connection</button>
        {remoteStored && <button type="button" className="button secondary" onClick={async () => {
          try { await chrome.storage.session.remove('remoteConnection'); setRemoteStored(false); notify('Remote gateway key removed.') }
          catch (error) { notify(errorMessage(error), true) }
        }}>Remove remote key</button>}</div>
      <small>The URL stays saved. Chrome clears the key when the browser session ends.</small>
    </form> :
    <form onSubmit={save} className="editor-body grid gap-3">
      <p>Chat uses OpenRouter’s free-model router. OpenRouter and its model provider receive the conversation, profile and site names, and the selected profile’s details and page field descriptions during a run. Photos go directly to the selected website.</p>
      <label>{stored ? 'Replace session API key' : 'Session API key'}<input type="password" autoComplete="off" spellCheck={false} value={key} onChange={e => setKey(e.target.value)} /></label>
      <div className="flex flex-wrap gap-2"><button className="button primary" disabled={!key.trim()}>Save key</button>
      {stored && <button className="button secondary" type="button" onClick={async () => {
        try { await chrome.storage.session.remove('routerKey'); setStored(false); notify('Session key removed.') }
        catch (error) { notify(errorMessage(error), true) }
      }}>Remove key</button>}</div>
      <small>Chrome clears this key when the browser session ends.</small>
    </form>}</section>
}

export function AssistantChat({ openSettings, openChat, sidebar, showSidebarHistory = true, popup = false, showStatusBar = popup }: {
  openSettings: () => void; openChat?: () => void; sidebar?: HTMLElement | null; showSidebarHistory?: boolean; popup?: boolean; showStatusBar?: boolean
}) {
  const [chat, setChat] = useState<ChatState>(initialChat)
  const [input, setInput] = useState('')
  const [loginName, setLoginName] = useState('')
  const [loginPassword, setLoginPassword] = useState('')
  const [provider, setProvider] = useState<ReturnType<typeof configuredAiProvider>>('ollama')
  const [hasKey, setHasKey] = useState(false)
  const [hasRemoteKey, setHasRemoteKey] = useState(false)
  const connected = provider === 'openrouter' ? hasKey : provider === 'remote' ? hasRemoteKey : true
  const connectLabel = provider === 'remote' ? 'Connect FreeLLMAPI' : 'Connect OpenRouter'
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [sending, setSending] = useState(false)
  const [entry, setEntry] = useState<EntryKind>()
  const [panel, setPanel] = useState<'add' | 'history' | 'schedules'>()
  const [schedulePlan, setSchedulePlan] = useState('')
  const [savedChats, setSavedChats] = useState<SavedChat[]>([])
  const [notice, setNotice] = useState('')
  const [profiles, setProfiles] = useState<Template[]>([])
  const [websites, setWebsites] = useState<Website[]>([])
  const [showSuggestions, setShowSuggestions] = useState(false)
  const [aiPrediction, setAiPrediction] = useState<{ draft: string; text: string }>()
  const [atEnd, setAtEnd] = useState(true)
  const [composerScroll, setComposerScroll] = useState(0)
  const log = useRef<HTMLDivElement>(null)
  const toolsPanel = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const submitting = useRef(false)
  const draftTouched = useRef(false)
  const busy = chat.phase !== 'idle'
  const suggestions = showSuggestions && atEnd && !busy && !sending ? suggestMessage(input, profiles, websites) : []
  const canRank = suggestions.length > 1
  useLayoutEffect(() => {
    const textarea = composer.current
    if (textarea) fitComposer(textarea)
  }, [input])
  useLayoutEffect(() => {
    const textarea = composer.current
    const editor = textarea?.parentElement
    if (!textarea || !editor) return
    let width = editor.clientWidth
    const observer = new ResizeObserver(() => {
      if (editor.clientWidth === width) return
      width = editor.clientWidth
      fitComposer(textarea)
    })
    observer.observe(editor)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!globalThis.chrome?.storage) return
    let mounted = true
    const refreshCatalog = () => void store.read().then(({ templates, websites }) => {
      if (mounted) { setProfiles(templates); setWebsites(websites) }
    }).catch(e => { if (mounted) setError(errorMessage(e)) })
    const change = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && Object.keys(changes).some(key => /^(template|website):/.test(key))) refreshCatalog()
      if (area === 'local' && changes.aiProvider) setProvider(configuredAiProvider(changes.aiProvider.newValue))
      if (area === 'local' && changes.savedAssistantChats) setSavedChats((changes.savedAssistantChats.newValue ?? []) as SavedChat[])
      if (area !== 'session') return
      if (changes[sessionKey]) setChat(changes[sessionKey].newValue as ChatState ?? initialChat)
      if (changes.routerKey) setHasKey(Boolean(changes.routerKey.newValue))
      if (changes.remoteConnection) setHasRemoteKey(Boolean(changes.remoteConnection.newValue))
    }
    chrome.storage.onChanged.addListener(change)
    void command({ action: 'init' }).then(async () => {
      refreshCatalog()
      const [data, settings] = await Promise.all([chrome.storage.session.get([sessionKey, 'routerKey', 'remoteConnection', 'chatDraft']), chrome.storage.local.get(['aiProvider', 'savedAssistantChats'])])
      if (!mounted) return
      setChat(data[sessionKey] as ChatState ?? initialChat)
      setHasKey(Boolean(data.routerKey))
      setHasRemoteKey(Boolean(data.remoteConnection))
      setProvider(configuredAiProvider(settings.aiProvider))
      setSavedChats((settings.savedAssistantChats ?? []) as SavedChat[])
      if (!draftTouched.current && typeof data.chatDraft === 'string') setInput(data.chatDraft)
      setReady(true)
    }).catch(e => { if (mounted) setError(errorMessage(e)) })
    return () => { mounted = false; chrome.storage.onChanged.removeListener(change) }
  }, [])
  useEffect(() => {
    if (log.current && chat.messages.length) log.current.scrollTop = log.current.scrollHeight
  }, [chat])
  useEffect(() => {
    if ((panel || entry) && log.current && toolsPanel.current) log.current.scrollTop = toolsPanel.current.offsetTop
  }, [panel, entry])
  useEffect(() => {
    if (!ready || !connected || !canRank || input.length > 600 || isChatKey(input) || isCredentialMessage(input)) return
    let port: chrome.runtime.Port | undefined
    let cancelled = false
    const timer = window.setTimeout(() => {
      port = chrome.runtime.connect({ name: 'draft-completion' })
      port.onDisconnect.addListener(() => { void chrome.runtime.lastError })
      port.onMessage.addListener((text: string) => {
        if (!cancelled) setAiPrediction({ draft: input, text })
        port?.disconnect()
      })
      port.postMessage(input)
    }, 700)
    return () => {
      cancelled = true
      clearTimeout(timer)
      port?.disconnect()
    }
  }, [ready, connected, canRank, input])
  function draft(text: string) {
    draftTouched.current = true
    setInput(text)
    setAiPrediction(undefined)
    void chrome.storage.session.set({ chatDraft: isChatKey(text) || isCredentialMessage(text) ? '' : text }).catch(e => setError(errorMessage(e)))
  }
  async function send(event: FormEvent) {
    event.preventDefault()
    if (!ready || !input.trim() || busy || submitting.current) return
    if (chat.plan.length && /^(?:yes[,]? )?schedule (?:it|this)[.!]?$/i.test(input.trim())) {
      setSchedulePlan(chat.planId)
      draft('')
      return
    }
    const creation = /^(?:please\s+)?(?:add|create|save|register)\s+(?:(?:a|an|new|another|one|a new)\s+)?(profile|website|site)(?:\s|[.!?]|$)/i.exec(input.trim())
    if (creation) {
      setEntry(creation[1].toLowerCase() === 'profile' ? 'profile' : 'website')
      setPanel(undefined)
      return
    }
    submitting.current = true
    setSending(true)
    setError('')
    try {
      if (!connected && !isCredentialMessage(input) && draftReference(input) === undefined && !isSubmissionStatusQuestion(input)) throw new Error(connectLabel + ' in Settings to send this message.')
      if (/\b(?:upload|submit|post|publish)\b/i.test(input)) {
        for (const match of input.matchAll(websiteAddressInText)) {
          const url = match[0].replace(/[),.;\]}]+$/, '')
          try {
            if (/(?:^|\/)(?:sign-?in|log-?in|auth)(?:\.(?:html?|php|aspx?))?(?:\/|$)/i.test(websiteUrl(url).pathname) &&
                !await chrome.permissions.request(hostPermission(url))) throw new Error('Grant Chrome access to this website so I can identify its upload form.')
          } catch (error) { if (error instanceof TypeError) continue; throw error }
        }
      }
      await command({ action: 'send', text: input })
      draft('')
    } catch (e) { setError(errorMessage(e)) }
    finally { submitting.current = false; setSending(false) }
  }
  async function switchChat(id?: string) {
    setError('')
    try {
      await command(id ? { action: 'restore-chat', id } : { action: 'new-chat' })
      draft('')
      setPanel(undefined)
      setEntry(undefined)
      setNotice('')
      openChat?.()
      composer.current?.focus()
    } catch (e) { setError(errorMessage(e)) }
  }
  async function deleteChat(id: string) {
    if (!window.confirm('Delete this conversation?')) return
    try {
      await command({ action: 'delete-chat', id })
      if (id === 'current') draft('')
    } catch (e) { setError(errorMessage(e)) }
  }
  async function start(action: 'run' | 'retry' | 'resume', id: string, jobs: Job[]) {
    setError('')
    try {
      const origins = [...new Set(jobs.map(job => hostPermission(job.destination.url).origins[0]))]
      if (!await chrome.permissions.request({ origins })) throw new Error('Chrome needs access to the selected websites.')
      await command({ action, id })
    } catch (e) { setError(errorMessage(e)) }
  }
  async function saveLogin(event: FormEvent, id: string) {
    event.preventDefault()
    setError('')
    try {
      await command({ action: 'save-credentials', id, username: loginName, password: loginPassword })
      setLoginName('')
      setLoginPassword('')
    } catch (e) { setError(errorMessage(e)) }
  }
  async function approveDraft(id: string, url: string) {
    setError('')
    try {
      if (!await chrome.permissions.request(hostPermission(url))) throw new Error('Chrome needs access to the draft website.')
      await command({ action: 'submit-draft', id })
    } catch (e) { setError(errorMessage(e)) }
  }
  async function readWebsite(id: string, url: string) {
    setError('')
    try {
      if (!await chrome.permissions.request(hostPermission(url))) throw new Error('Chrome needs access to read the website.')
      await command({ action: 'read-website', id })
    } catch (e) { setError(errorMessage(e)) }
  }
  const submitted = chat.rows.filter(row => row.status === 'Submitted').length
  const currentJob = chat.rows.find(row => row.status === 'Running')
  const draftToSubmit = chat.draftSubmission
  const websiteQuestion = chat.websiteQuestion
  const workflowPrompt = [...chat.messages].reverse().find(message => message.role === 'user')?.content ?? ''
  const expectsSchedule = /\b(?:schedul\w*|tomorrow|today|later|\d{1,2}:\d{2}|\d{1,2}\s*(?:am|pm)|next\s+(?:week|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i.test(workflowPrompt.replace(websiteAddressInText, ''))
  const modelChoice = aiPrediction?.draft === input && suggestions.includes(aiPrediction.text) ? aiPrediction.text : undefined
  const completion = modelChoice ?? suggestions[0]
  const ghost = completion?.slice(input.length)
  const current = chat.conversation?.id ?? 'current'
  const conversations = savedChats.filter(item => item.id !== current)
  if (chat.messages.length) conversations.push({ id: current, savedAt: chat.conversation?.savedAt ?? '\uffff', title: chat.conversation?.title, messages: chat.messages })
  const historyRows = conversations.length ? conversations.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || a.id.localeCompare(b.id)).map(item => {
    const selected = item.id === current && chat.messages.length > 0
    const title = item.title || 'Untitled conversation'
    return <div className={'conversation-row' + (selected ? ' current' : '')} key={item.id}>
      <button aria-current={selected ? 'true' : undefined} disabled={!selected && (busy || sending)} onClick={() => selected ? openChat?.() : void switchChat(item.id)} title={title}>{title}</button>
      <button className="conversation-delete" aria-label={'Delete ' + title} title="Delete conversation" disabled={busy || sending} onClick={() => void deleteChat(selected ? 'current' : item.id)}><Trash2 size={15} aria-hidden="true" /></button>
    </div>
  }) : <p className="conversation-empty">No conversations yet.</p>
  const activeChatOpIds = new Set<string>([
    ...(chat.conversation?.id ? [`assistant-plan:${chat.conversation.id}`] : []),
    ...chat.rows.flatMap(row => row.attemptId ? [row.attemptId] : []),
  ])
  return <>
    {sidebar && createPortal(<>
      {/* <button className="conversation-new" disabled={!ready || busy || sending} onClick={() => void switchChat()}>
        <Plus size={17} aria-hidden="true" />New chat
      </button> */}
      {showSidebarHistory && <>
        <h2 className="conversation-heading">Conversations</h2>
        <div className="conversation-list">{historyRows}</div>
      </>}
    </>, sidebar)}
    <section className="panel chat-panel">
      {popup && <div className="panel-head chat-header"><h2><img className="chat-mark" src="./icons/assistant-48.png" alt="" />AI Assistant</h2>
        <button className="button secondary small chat-dashboard" onClick={() => void chrome.runtime.openOptionsPage().catch(e => setError(errorMessage(e)))}>Dashboard <ExternalLink size={13} /></button>
        <div className="chat-tools chat-header-actions">
          <button className="button secondary small" aria-label="Add website or profile" aria-expanded={panel === 'add'} onClick={() => setPanel(panel === 'add' ? undefined : 'add')}><Plus size={14} />Add</button>
          <button className="button secondary small" aria-expanded={panel === 'history'} onClick={() => setPanel(panel === 'history' ? undefined : 'history')}><History size={14} />Chat history</button>
          <button className="button secondary small" aria-expanded={panel === 'schedules'} onClick={() => setPanel(panel === 'schedules' ? undefined : 'schedules')}><CalendarClock size={14} />Schedules</button>
          {/* <button className="button secondary small" disabled={!ready || busy || sending} onClick={() => void switchChat()}>New chat</button> */}
          <button className="button secondary small" onClick={openSettings}><Settings2 size={14} />{connected ? 'Settings' : connectLabel}</button>
        </div>
      </div>}
      <div className="chat-log" ref={log} role="log" aria-label="Chat conversation" tabIndex={0}>
        {(panel || entry || notice) && <div ref={toolsPanel}>
        {panel === 'add' && <div className="chat-tools"><button className="button secondary small" onClick={() => { setEntry('website'); setPanel(undefined) }}>Add website</button><button className="button secondary small" onClick={() => { setEntry('profile'); setPanel(undefined) }}>Add profile</button></div>}
        {panel === 'history' && <section className="chat-plan"><h3>Saved chats</h3>
          {historyRows}
        </section>}
        {panel === 'schedules' && <ScheduleList onError={setError} />}
        {entry && <CreateEntry kind={entry} close={() => setEntry(undefined)} saved={message => { setEntry(undefined); draft(''); setNotice(message) }} />}
        {notice && <p className="notice" role="status">{notice}</p>}
        </div>}
        {!chat.messages.length && <div className="chat-empty"><img className="chat-mark" src="./icons/assistant-128.png" alt="" /><h3>What would you like to do?</h3><button type="button" className="button secondary small" onClick={() => { draft("Submit Arjun and Dev's profiles to Casting Profile"); composer.current?.focus() }}>Prepare a casting workflow</button></div>}
        {chat.messages.map((message, i) => {
          if (message.jobId && chat.rows.some(row => row.id === message.jobId)) return null
          return <div className={'chat-message ' + message.role} key={i} tabIndex={message.sentAt ? 0 : undefined}>
            <div className="message-bubble">
              <strong>{message.role === 'user' ? 'You' : 'Assistant'}</strong>
              {message.role === 'assistant' ? <AssistantReply content={message.content} catalogTopic={message.catalogTopic} />
                : <div className="message-content"><p>{message.content}</p></div>}
              {message.links?.map(site => <div key={site.url}><small>{site.url}</small><button className="button secondary small" onClick={() => void chrome.tabs.create({ url: site.url }).catch(e => setError(errorMessage(e)))}><ExternalLink size={14} />Open website</button></div>)}
            </div>
            {(message.sentAt || message.role === 'user') && <div className="message-meta">
              {message.sentAt && <MessageTime sentAt={message.sentAt} />}
              {message.role === 'user' && <CopyMessageButton key={current + ':' + (message.sentAt ?? message.content)} text={message.content} onError={setError} />}
            </div>}
          </div>
        })}
        {chat.rows.length > 0 && <section className="chat-results" aria-label="Profile results">
          <h3>Workflow progress</h3>
          {chat.rows.some(row => row.job.submit) && <small>{submitted} of {chat.rows.filter(row => row.job.submit).length} confirmed</small>}
          {chat.rows.map(row => <article className="job-row" key={row.id} aria-label={row.job.profile.name}>
            <header><strong>{row.job.profile.name}</strong><span className={'badge ' + ({ Submitted: 'completed', 'Needs review': 'review-required', 'Sign-in required': 'review-required', Failed: 'failed', Running: 'running' } as Record<string,string>)[row.status]}>{row.status}</span></header>
            <small>{row.job.destination.name}</small>
            {row.status !== 'Running' && row.note && <p>{row.note}</p>}
            {row.receipt && <blockquote><p>{row.receipt.text}</p><small>{new Date(row.receipt.confirmedAt).toLocaleString()}</small></blockquote>}
            <div className="chat-tools">
              {!row.receipt && (row.status !== 'Queued' || busy) && <button className="link-button" onClick={() => void command({ action: 'view', id: row.id }).catch(e => setError(errorMessage(e)))}>
                {row.status === 'Sign-in required' ? 'Open sign-in page' : row.status === 'Draft ready' ? 'Open filled form' : 'Open website'}</button>}
              {row.status === 'Sign-in required' && !chat.plan.length && <button className="button primary small" disabled={busy || !connected}
                onClick={() => void start('resume', row.id, pausedWorkflow(chat.rows, row.id).map(item => item.job))}>Resume workflow</button>}
              {row.retryable && !chat.plan.length && <button className="button secondary small" disabled={busy || !connected} onClick={() => void start('retry', row.id, [row.job])}>Retry profile</button>}
            </div>
            {row.status === 'Sign-in required' && !chat.plan.length && <form className="grid gap-2 mt-2" onSubmit={event => void saveLogin(event, row.id)}>
              <label>Login email or username<input autoComplete="username" value={loginName} onChange={event => setLoginName(event.target.value)} required /></label>
              <label>Login password<input type="password" autoComplete="current-password" value={loginPassword} onChange={event => setLoginPassword(event.target.value)} required /></label>
              <button className="button primary small justify-self-start" disabled={busy}>Save login and resume</button>
              <small>Or reply in chat on separate lines: Email: your address and Password: your password. The password will be hidden from chat history.</small>
            </form>}
          </article>)}
        </section>}
        {websiteQuestion && <section className="chat-plan" aria-label="Website access">
          <div><strong>{websiteQuestion.site.name}</strong><small>{websiteQuestion.site.url}</small></div>
          <button className="button primary" disabled={busy} onClick={() => void readWebsite(websiteQuestion.id, websiteQuestion.site.url)}>Read website</button>
        </section>}
        {draftToSubmit && <section className="chat-plan" aria-label="Submit filled form">
          <h3>Submit filled form</h3>
          <div><strong>{draftToSubmit.profile}</strong><small>{draftToSubmit.url}</small>
            {draftToSubmit.filenameOnly && <p>This form sends the photo filename only.</p>}
          </div>
          <div className="chat-tools">
            <button className="button primary" disabled={busy} onClick={() => void approveDraft(draftToSubmit.id, draftToSubmit.url)}>Submit form</button>
            <button className="button secondary" disabled={busy} onClick={() => void command({ action: 'cancel-draft-submission', id: draftToSubmit.id }).catch(e => setError(errorMessage(e)))}>Cancel</button>
          </div>
        </section>}
        {chat.plan.length > 0 && <div className="chat-plan"><h3>Proposed workflow</h3>
          {chat.plan.map(job => <div key={job.profile.id + job.destination.url}><strong>{job.profile.name} · {job.submit ? 'Fill and submit' : 'Fill for review'}</strong><small>{job.destination.url}</small><p>{job.instructions || 'Use the saved profile details and matching photos.'}</p>
            {job.details.map(detail => <p key={detail.id}>{detail.label} · {detail.value}</p>)}</div>)}
          <div className="chat-tools">
            <button className="button primary" disabled={busy || !connected} onClick={() => void start('run', chat.planId, chat.plan)}>Run workflow</button>
            <button className="button secondary" aria-expanded={expectsSchedule || schedulePlan === chat.planId} onClick={() => setSchedulePlan(chat.planId)}>Schedule</button>
            <button className="button secondary small" onClick={() => void command({ action: 'cancel-plan', id: chat.planId }).catch(e => setError(errorMessage(e)))}>Cancel</button>
          </div>
          {(expectsSchedule || schedulePlan === chat.planId) && <ScheduleForm key={chat.planId} planId={chat.planId} jobs={chat.plan} prompt={workflowPrompt} done={() => { setSchedulePlan(''); setPanel('schedules') }} />}
        </div>}
        {(busy || sending) && <WorkingStatus
          workflow={currentJob ? `Form Automation · ${currentJob.job.profile.name}` : 'AI Assistant'}
          text={currentJob?.note || (chat.phase === 'running' ? 'Preparing form data...' : 'Understanding your request...')}
        />}
        {showStatusBar && <ExecutionStatusBar compact excludeOperationIds={activeChatOpIds} />}
      </div>
      <form className="chat-compose" onSubmit={send}>
        {error && <p className="notice error" role="alert">{error}</p>}
        <div className="chat-input">
          <div className="chat-editor">
          {ghost?.trim() && <div className="chat-ghost" aria-hidden="true"><div style={{ transform: 'translateY(-' + composerScroll + 'px)' }}><span>{input}</span>{ghost}</div></div>}
          <textarea aria-label="Message" aria-autocomplete="inline"
          ref={composer} rows={1} value={input} onBlur={() => setShowSuggestions(false)}
          onScroll={event => setComposerScroll(event.currentTarget.scrollTop)}
          onSelect={event => setAtEnd(event.currentTarget.selectionStart === event.currentTarget.value.length)}
          onChange={event => { draft(event.target.value); setShowSuggestions(true); setAtEnd(event.target.selectionStart === event.target.value.length) }} placeholder="Ask a question or request a workflow…"
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (ghost?.trim() && event.key === 'Escape') {
              event.preventDefault()
              setShowSuggestions(false)
            } else if (completion && ghost?.trim() && event.key === 'Tab' && !event.shiftKey) {
              event.preventDefault()
              draft(completion)
              setAtEnd(true)
            } else if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              if (event.repeat) return
              event.currentTarget.form?.requestSubmit()
            }
          }} />
          </div>
          <button className={'button ' + (busy ? 'secondary' : 'primary')} type={busy ? 'button' : 'submit'}
            aria-label={busy ? 'Stop' : 'Send'} title={busy ? 'Stop current task' : 'Send'}
            disabled={!ready || (!busy && (sending || !input.trim()))}
            onClick={busy ? () => void command({ action: 'stop' }).catch(e => setError(errorMessage(e))) : undefined}>
            {busy ? <X size={18} aria-hidden="true" /> : <ArrowUp size={18} aria-hidden="true" />}
          </button>
        </div>
        <div className="chat-compose-footer"><small>{busy ? 'Shift+Enter for a new line'
          : ghost?.trim() ? 'Tab to accept · Enter to send' : 'Enter to send · Shift+Enter for a new line'}</small></div>
      </form>
    </section>
  </>
}
