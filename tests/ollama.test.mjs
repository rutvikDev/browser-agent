import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ollamaCompletion } from '../src/assistant/ollama.ts'

globalThis.chrome = {
  declarativeNetRequest: { updateSessionRules: async () => {} },
  runtime: { id: 'ollama-test', getPlatformInfo: async () => ({}) },
}

function waitForAbort(signal) {
  signal.throwIfAborted()
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}

test('a timed-out Ollama request gets a fresh deadline and can complete', async t => {
  const signals = []
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    signals.push(signal)
    if (signals.length === 1) return waitForAbort(signal)
    signal.throwIfAborted()
    return Response.json({ message: { content: '{"ready":true}' } })
  })

  assert.equal(await ollamaCompletion('Prepare a draft.', {}, { attemptTimeoutMs: 25 }), '{"ready":true}')
  assert.equal(signals.length, 2)
  assert.equal(signals[0].reason.name, 'TimeoutError')
  assert.notEqual(signals[0], signals[1])
})

test('repeated Ollama timeouts stop with an actionable error', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, { signal }) => waitForAbort(signal))

  await assert.rejects(ollamaCompletion('Prepare a draft.', {}, { attemptTimeoutMs: 25 }), /Check the Ollama server and tunnel/)
  assert.equal(fetch.mock.callCount(), 2)
})

test('caller cancellation aborts Ollama without retrying', async t => {
  const controller = new AbortController()
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    controller.abort()
    signal.throwIfAborted()
  })

  await assert.rejects(ollamaCompletion('Prepare a draft.', {}, { signal: controller.signal }), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 1)
})
