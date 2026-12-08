export const gatewayBase = 'http://127.0.0.1:3001/v1'
export const isChatKey = (text: string) => /(?:sk-or-|sk-cp-|freellmapi-)[a-z0-9_-]+/i.test(text)
export type GatewayModel = 'auto:fast' | 'auto:smart'

export function localCompletion(system: string, input: unknown, signal: AbortSignal, model: GatewayModel): Promise<string> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connectNative('com.smartbrowser.freellmapi')
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      port.disconnect()
    }
    const abort = () => { finish(); reject(signal.reason) }
    const timer = setTimeout(() => { finish(); reject(new Error('The local connector took too long to reply. Check the FreeLLMAPI dashboard.')) }, 190000)
    signal.addEventListener('abort', abort, { once: true })
    port.onDisconnect.addListener(() => {
      const reason = chrome.runtime.lastError?.message
      finish()
      reject(new Error('FreeLLMAPI connector disconnected. ' + (reason ?? 'Check the local installation.')))
    })
    port.onMessage.addListener(reply => {
      finish()
      if (reply?.error) reject(new Error('FreeLLMAPI — ' + reply.error))
      else if (typeof reply?.content === 'string' && reply.content.trim()) resolve(reply.content.trim())
      else reject(new Error('FreeLLMAPI returned an empty answer. Check the active provider.'))
    })
    port.postMessage({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(input) }] })
  })
}
