export const ollamaOrigin = 'https://harmonics-botany-duration.ngrok-free.dev'
export const ollamaModel = 'gemma4:e2b'
export const ollamaUrlKey = 'ollama-base-url'

export function ollamaBaseUrl(value: string) {
  const url = new URL(value.trim())
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Enter an HTTP or HTTPS Ollama URL without credentials, a query, or a fragment.')
  }
  const path = url.pathname.replace(/\/+$/, '').replace(/\/api(?:\/(?:chat|tags|generate))?$/, '')
  return url.origin + path
}

export async function readOllamaUrl() {
  const settings = await globalThis.chrome?.storage?.local?.get(ollamaUrlKey)
  const saved = settings?.[ollamaUrlKey]
  return typeof saved === 'string' ? ollamaBaseUrl(saved) : ollamaOrigin
}

export class OllamaTunnelOfflineError extends Error {
  constructor() {
    super('The Ollama tunnel is offline. Reconnect ngrok on the computer running Ollama.')
  }
}

class RetryableOllamaError extends Error {}

function allowOllamaRequests(base: string, ruleId = 1) {
  // Ollama rejects Chrome extension origins. Limit the header change to our own API requests.
  const escaped = base.replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&')
  return chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [ruleId],
    addRules: [{
      id: ruleId,
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Origin', operation: 'remove' }] },
      condition: {
        regexFilter: '^' + escaped + '/api/', initiatorDomains: [chrome.runtime.id],
        resourceTypes: ['xmlhttprequest'], requestMethods: ['post', 'get'],
      },
    }],
  })
}

export async function testOllamaConnection(value: string) {
  const base = ollamaBaseUrl(value)
  await allowOllamaRequests(base, 2)
  const response = await fetch(base + '/api/tags', {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { 'ngrok-skip-browser-warning': '1' },
  })
  if (response.headers.get('ngrok-error-code') === 'ERR_NGROK_3200') throw new OllamaTunnelOfflineError()
  if (!response.ok) throw new Error(`Ollama connection test returned HTTP ${response.status}.`)
  const data = await response.json().catch(() => null)
  if (!Array.isArray(data?.models)) throw new Error('This URL did not return an Ollama model list.')
  return data.models.some((entry: { name?: string; model?: string } | null) => entry?.name === ollamaModel || entry?.model === ollamaModel)
}

async function waitRetry(delayMs: number, signal: AbortSignal) {
  signal.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, delayMs)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function probeOllamaTunnel(base: string, signal: AbortSignal): Promise<'ok' | 'offline' | string> {
  if (signal.aborted) return 'aborted'
  try {
    const response = await fetch(base + '/api/tags', {
      method: 'GET', credentials: 'omit', redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      headers: { 'ngrok-skip-browser-warning': '1' },
    })
    if (response.headers.get('ngrok-error-code') === 'ERR_NGROK_3200') return 'offline'
    if (!response.ok) return `HTTP ${response.status}`
    return 'ok'
  } catch (error) {
    return error instanceof Error && error.message ? error.message : 'unreachable'
  }
}

type OllamaRequestOptions = {
  signal?: AbortSignal
  // An explicit deadline allows a single retry when the request times out.
  attemptTimeoutMs?: number
  maxAttempts?: number
  maxOutputTokens?: number
  schema?: Record<string, unknown>
  temperature?: number
}

export async function ollamaCompletion(system: string, input: unknown, {
  signal = new AbortController().signal, attemptTimeoutMs, maxAttempts: maxAttemptsOption, maxOutputTokens, schema, temperature = 0,
}: OllamaRequestOptions) {
  const base = await readOllamaUrl()
  const payload = JSON.stringify({
    model: ollamaModel, format: schema ?? 'json', think: false, stream: false,
    options: { temperature, num_predict: maxOutputTokens },
    messages: [{ role: 'system', content: system }, {
      role: 'user',
      content: JSON.stringify(input) + '\n\nFollow the system instructions using the JSON above as input. Return one JSON object with the requested response keys.',
    }],
  })
  const maxAttempts = maxAttemptsOption ?? 3
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted()
    await allowOllamaRequests(base)
    const timeout = AbortSignal.timeout(attemptTimeoutMs ?? 120000)
    // Keep the service worker awake only while Ollama is processing the request.
    const keepAlive = setInterval(() => void chrome.runtime.getPlatformInfo(), 25000)
    try {
      const response = await fetch(base + '/api/chat', {
        method: 'POST', credentials: 'omit', redirect: 'error', signal: AbortSignal.any([signal, timeout]),
        headers: { 'Content-Type': 'application/json', 'ngrok-skip-browser-warning': '1' },
        body: payload,
      })
      if (!response.ok) {
        if (response.headers.get('ngrok-error-code') === 'ERR_NGROK_3200') throw new OllamaTunnelOfflineError()
        const message = `Ollama returned HTTP ${response.status}. Check the tunnel and whether ${ollamaModel} is available.`
        if (response.status === 502 || response.status === 503 || response.status === 504 || response.status === 429) {
          throw new RetryableOllamaError(message)
        }
        throw new Error(message)
      }
      const raw = await response.text()
      if (!raw.trim()) throw new RetryableOllamaError('Ollama returned an empty HTTP response.')
      let parsed: { message?: { content?: unknown } }
      try {
        parsed = JSON.parse(raw) as { message?: { content?: unknown } }
      } catch (parseError) {
        const contentType = response.headers.get('content-type') || 'unknown content-type'
        const htmlHint = /<!doctype|<html/i.test(raw) ? ' (HTML page returned instead of JSON)' : ''
        const detail = parseError instanceof Error ? parseError.message : 'invalid JSON'
        throw new RetryableOllamaError(`Could not parse Ollama JSON (${contentType}${htmlHint}: ${detail}).`)
      }
      const content = parsed?.message?.content
      if (typeof content !== 'string' || !content.trim()) throw new RetryableOllamaError('Ollama returned an empty reply.')
      return content
    } catch (error) {
      signal.throwIfAborted()
      const timedOut = timeout.aborted
      if (timedOut && (attemptTimeoutMs === undefined || attempt >= 2)) {
        throw new Error('Ollama took too long to reply. Check the Ollama server and tunnel, then try again.')
      }
      const transient = timedOut || error instanceof TypeError || error instanceof SyntaxError || error instanceof RetryableOllamaError
      if (!transient) throw error
      if (attempt < maxAttempts) {
        await waitRetry(attempt * 700, signal)
        continue
      }
      const detail = error instanceof Error && error.message ? error.message : 'network error'
      if (error instanceof TypeError || error instanceof SyntaxError) {
        const probe = await probeOllamaTunnel(base, signal)
        if (probe === 'offline') throw new OllamaTunnelOfflineError()
        if (probe === 'ok') {
          throw new Error(`Could not read a chat response from Ollama (${detail}). The model-list endpoint is reachable.`)
        }
        throw new Error(`Could not reach Ollama at ${base}. ${detail}. Connection check returned ${probe}.`)
      }
      throw new Error(detail)
    } finally {
      clearInterval(keepAlive)
    }
  }
}
