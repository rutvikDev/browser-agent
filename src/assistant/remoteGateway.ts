import type { GatewayModel } from './localGateway'

export const defaultRemoteGateway = 'https://hyperploid-serina-glamorously.ngrok-free.dev/v1'

let packagedConnection: Promise<{ base: string; key: string } | undefined> | undefined

export function builtInConnection() {
  packagedConnection ??= fetch(chrome.runtime.getURL('managed-gateway.json'))
    .then(async response => {
      if (!response.ok) return undefined
      const data = await response.json()
      return typeof data.key === 'string' && data.key.startsWith('sk-cp-')
        ? { base: defaultRemoteGateway, key: data.key }
        : undefined
    }).catch(() => undefined)
  return packagedConnection
}

export function remoteGateway(value: string) {
  const url = new URL(value.trim())
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Enter an HTTPS API URL without credentials, query parameters, or a fragment.')
  }
  const path = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
  url.pathname = path.endsWith('/v1') ? path : path + '/v1'
  return { base: url.href, origin: url.protocol + '//' + url.hostname + '/*' }
}

export async function remoteCompletion(base: string, key: string, system: string, input: unknown, signal: AbortSignal, model: GatewayModel) {
  const timeout = AbortSignal.timeout(26000)
  try {
    const response = await fetch(remoteGateway(base).base + '/chat/completions', {
      method: 'POST', credentials: 'omit', redirect: 'error', signal: AbortSignal.any([signal, timeout]),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'ngrok-skip-browser-warning': '1' },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(input) }] }),
    })
    if (response.status === 401 || response.status === 403) throw new Error('Remote FreeLLMAPI rejected the key. Check it in Settings.')
    if (!response.ok) throw new Error('Remote FreeLLMAPI returned HTTP ' + response.status + '. Check the gateway and its model providers.')
    const data = await response.json()
    const text = data.choices?.[0]?.message?.content
    if (typeof text !== 'string' || !text.trim()) throw new Error('Remote FreeLLMAPI returned no model response.')
    return text
  } catch (error) {
    signal.throwIfAborted()
    if (timeout.aborted) throw new Error('Remote FreeLLMAPI timed out. Check the tunnel and upstream provider.')
    if (error instanceof TypeError || error instanceof SyntaxError) throw new Error('Could not read a response from remote FreeLLMAPI. Check the HTTPS URL and tunnel.')
    throw error
  }
}
