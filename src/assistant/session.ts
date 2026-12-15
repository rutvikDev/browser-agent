import type { Destination, Job, Message } from './router'
import type { Activity } from '../data'

export type JobStatus = 'Queued' | 'Running' | 'Sign-in required' | 'Submitted' | 'Draft ready' | 'Needs review' | 'Failed' | 'Stopped'
export type JobRow = {
  id: string; job: Job; status: JobStatus; note: string; retryable: boolean
  attemptId?: string; tabId?: number; viewed?: boolean; receipt?: Activity['receipt']
}
export type Conversation = { id: string; savedAt: string; title?: string }
export type ChatState = {
  messages: Message[]; phase: 'idle' | 'planning' | 'running'; plan: Job[]; planId: string; rows: JobRow[]
  conversation?: Conversation
  draftSubmission?: { id: string; profile: string; url: string; filenameOnly: boolean }
  websiteQuestion?: { id: string; site: Destination }
}
export const sessionKey = 'assistantChat'
export const initialChat: ChatState = { messages: [], phase: 'idle', plan: [], planId: '', rows: [] }
export type SavedChat = Conversation & { startedAt?: string; messages: Message[] }
export type ChatCommand =
  | { action: 'init' | 'stop' | 'new-chat' }
  | { action: 'send'; text: string }
  | { action: 'save-credentials'; id: string; username: string; password: string }
  | { action: 'restore-chat' | 'delete-chat'; id: string }
  | { action: 'schedule'; id: string; times: number[] }
  | { action: 'cancel-schedule'; id: string }
  | { action: 'run' | 'cancel-plan' | 'retry' | 'resume' | 'view' | 'submit-draft' | 'cancel-draft-submission' | 'read-website'; id: string }

export function pausedWorkflow(rows: JobRow[], id: string) {
  const paused = rows.find(row => row.id === id && row.status === 'Sign-in required')
  return paused ? [paused, ...rows.filter(row => row.status === 'Queued')] : []
}

export function chatCredentials(text: string) {
  const username = /(?:^|\b)(?:email|username|login)\s*[:=]\s*([^\s;,|·]+)/i.exec(text)?.[1]?.trim()
  const password = /(?:^|\b)password\s*[:=]\s*(\S+)/i.exec(text)?.[1]?.trim()
  if (username && password) return { username, password }
  const short = /^\s*([^\s/@]+@[^\s/@]+)\s*\/\s*([^\s]+)(?=\s|$)/i.exec(text)
  return short ? { username: short[1], password: short[2] } : undefined
}

export function isCredentialMessage(text: string) {
  return /\bpassword\s*[:=]/i.test(text) || /^\s*[^\s/@]+@[^\s/@]+\s*\/\s*\S+/i.test(text) ||
    /\S+@\S+/.test(text) && /\bpassword\b/i.test(text)
}

export function draftReference(text: string) {
  const request = /^(?:(?:ok(?:ay)?|yes)[,\s]+)?(?:(?:can|could|would|will)\s+you\s+)?(?:please\s+)?submit\s+(.+?)\s*[.!?]*$/i.exec(text.trim())
  if (!request) return
  const reference = request[1].replace(/\s+(?:as well|too|please)$/i, '').trim()
  if (/^(?:it|them|this|that)$/i.test(reference)) return ''
  const named = /^(?:(?:the|this|that|my|current)\s+)?(?:draft form|draft|form)\s+for\s+([\p{L}\p{M}][\p{L}\p{M}'’-]*(?:\s+[\p{L}\p{M}'’-]+){0,3})$/iu.exec(reference)
  if (named) return named[1].toLowerCase()
  const form = /^(?:(?:the|that|this|my|current)\s+)?(?:(.*?)\s+)?(?:(?:draft|deaft)\s+form|drafts?|deaft|forms?)$/i.exec(reference)
  if (form) return (form[1] ?? '').replace(/['’]s$/i, '').toLowerCase()
}

export function confirmsWorkflow(text: string) {
  return draftReference(text) === '' ||
    /^(?:(?:ok(?:ay)?|yes)[,\s]+)?(?:please\s+)?(?:run|go ahead with)\s+(?:it|them|(?:(?:the|this|that)\s+)?(?:workflow|plan))[.!?]*$/i.test(text.trim()) ||
    /^(?:ok(?:ay)?|yes|go ahead)(?:,? please)?[.!?]*$/i.test(text.trim())
}

export function isSubmissionStatusQuestion(text: string) {
  const question = text.trim().replace(/^(?:hi|hey|hello)[,\s]+/i, '')
  return /^did\s+(?:you|it|(?:the|this|that)\s+(?:form|submission|upload|post))\s+(?:(?:actually|already)\s+)?(?:submit|upload|post|publish|go through|succeed)\b/i.test(question) ||
    /^(?:have|has)\s+(?:you|it|they|the (?:profiles?|forms?|submission|upload|post))\s+(?:been\s+)?(?:submitted|uploaded|posted|published|gone through)\b/i.test(question) ||
    /^(?:was|were|is|are)\s+(?:it|this|that|they|(?:the|this|that)\s+(?:profiles?|forms?|submission|upload|post))\s+(?:submitted|uploaded|posted|published)(?:\s+(?:yet|successfully))?[.!?]*$/i.test(question) ||
    /^(?:(?:what(?:'s|’s| is)|check|show)\s+(?:the\s+)?)?(?:submission|upload|posting)\s+status[.!?]*$/i.test(question)
}

export async function command(request: ChatCommand) {
  const reply = await chrome.runtime.sendMessage({ channel: 'assistant', ...request })
  if (!reply?.ok) throw new Error(reply?.error || 'The assistant could not process this request.')
}
