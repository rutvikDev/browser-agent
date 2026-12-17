import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const copyModule = new URL('../src/assistant/postingCopy.ts', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === copyModule && ['./ollama', './postingTitle'].includes(specifier)) {
      return nextResolve(specifier + '.ts', context)
    }
    return nextResolve(specifier, context)
  },
})
const { writePostingCopy, postingBodyHtml } = await import(copyModule)
hooks.deregister()

globalThis.chrome = {
  declarativeNetRequest: { updateSessionRules: async () => {} },
  runtime: { id: 'posting-copy-test', getPlatformInfo: async () => ({}) },
}

const reference = {
  name: 'Ari', city: 'Reading', date: '2026-12-16', timezone: 'America/New_York',
  title: 'Ari visiting Harrisburg today!',
}

function mockOpening(t, opening) {
  return t.mock.method(globalThis, 'fetch', async (_url, request) => {
    const payload = JSON.parse(request.body)
    assert.deepEqual(payload.format.required, ['opening', 'sourceQuote'])
    return Response.json({ message: { content: JSON.stringify({ opening, sourceQuote: '' }) } })
  })
}

test('preserves reference body, contacts, links, and rate without adding an extra header', async t => {
  const body = 'Share your preferred date and time.\n\n$125 for 45 minutes, from 5:30 PM.\n' +
    'Contact 202-555-0142 or ari@example.test. Details: https://example.test/Harrisburg?slot=3'
  const fetch = mockOpening(t, '')
  const copy = await writePostingCopy({ ...reference, body })
  assert.match(copy.title, /Ari in Reading/)
  assert.equal(copy.body, body)
  assert.equal(copy.protectedSource, true)
  assert.equal(fetch.mock.callCount(), 0)
  const html = postingBodyHtml(copy.body)
  assert.equal(html.includes('font-size: 14pt'), false)
  assert.ok(html.startsWith('<p>Share your preferred date and time.</p>'))
})

test('updates the scheduled city in protected body without prepending an opening header', async t => {
  const body = 'Ari is in Harrisburg today.\n\nDirect contact: 202-555-0142. Reference number: 713.'
  const fetch = mockOpening(t, '')
  const copy = await writePostingCopy({ ...reference, body })
  assert.equal(copy.body, body.replace('in Harrisburg today', 'in Reading today'))
  assert.equal(copy.protectedSource, true)
  assert.equal(fetch.mock.callCount(), 0)
})

test('updates the city when the reference introduction continues with a verb', async t => {
  const body = 'Ari in Harrisburg is ready to meet. Tell us how long you would like the visit to last.\n\n' +
    'Contact 202-555-0142. $125 for 45 minutes, from 5:30 PM.\nhttps://example.test/Harrisburg?slot=3'
  const copy = await writePostingCopy({ ...reference, body })
  assert.match(copy.title, /Ari in Reading/)
  assert.equal(copy.body, body.replace('Ari in Harrisburg is', 'Ari in Reading is'))
  assert.equal(copy.protectedSource, true)
})

test('updates posting-city greetings and later introductions while keeping original facts', async () => {
  const body = 'Hey Harrisburg, please read carefully.\n\n' +
    'Share your preferred date and time. I’m currently in Harrisburg today.\n\n' +
    'The original ad was shared in Harrisburg. Contact 202-555-0142 or ari@harrisburg.example.\n' +
    'https://example.test/Harrisburg?slot=3\n$125 for 45 minutes, from 5:30 PM. Reference 713.'
  const copy = await writePostingCopy({ ...reference, body })
  assert.match(copy.title, /Ari in Reading/)
  assert.equal(copy.body, body.replace('Hey Harrisburg', 'Hey Reading').replace('in Harrisburg today', 'in Reading today'))
  assert.equal(copy.protectedSource, true)
})

test('leaves city-specific availability intact and explains a conflict with the target city', async t => {
  const fetch = mockOpening(t, '')
  const body = 'Ari is available only in Harrisburg. Contact 202-555-0142.'
  await assert.rejects(writePostingCopy({ ...reference, body }), /limits availability to Harrisburg.*covers Reading/)
  assert.equal(fetch.mock.callCount(), 0)
})

test('strips the 18+ emoji from generated copy titles while preserving allowed emojis and body text', async t => {
  const body = 'Ari is in Reading today.\n\nContact 202-555-0142.'
  const fetch = mockOpening(t, '')
  const copy = await writePostingCopy({ ...reference, name: '🔞 Ari 🔞\uFE0F', city: 'Reading 🔞', body })
  assert.equal(copy.title.includes('🔞'), false)
  assert.match(copy.title, /Ari in Reading/)
  assert.equal(fetch.mock.callCount(), 0)
})
