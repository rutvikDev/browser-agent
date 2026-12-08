import type { Destination, Job, Message } from './router'
import type { Activity } from '../data'

export type JobStatus = 'Queued' | 'Running' | 'Submitted' | 'Draft ready' | 'Needs review' | 'Failed' | 'Stopped'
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
  | { action: 'restore-chat' | 'delete-chat'; id: string }
  | { action: 'schedule'; id: string; times: number[] }
  | { action: 'cancel-schedule'; id: string }
  | { action: 'run' | 'cancel-plan' | 'retry' | 'view' | 'submit-draft' | 'cancel-draft-submission' | 'read-website'; id: string }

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

export async function command(request: ChatCommand) {
  const reply = await chrome.runtime.sendMessage({ channel: 'assistant', ...request })
  if (!reply?.ok) throw new Error(reply?.error || 'The assistant could not process this request.')
}
