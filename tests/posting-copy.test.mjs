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
const { writePostingCopy } = await import(copyModule)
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

test('writes a new opening and preserves contact details, a link, and a single rate exactly', async t => {
  const body = 'Share your preferred date and time.\n\n$125 for 45 minutes, from 5:30 PM.\n' +
    'Contact 202-555-0142 or ari@example.test. Details: https://example.test/Harrisburg?slot=3'
  const opening = 'When reaching out about Ari in Reading, share the date and time you have in mind.'
  const fetch = mockOpening(t, opening)
  const copy = await writePostingCopy({ ...reference, body })
  assert.match(copy.title, /Ari in Reading/)
  assert.equal(copy.body, opening + '\n\n' + body)
  assert.equal(copy.protectedSource, true)
  assert.equal(fetch.mock.callCount(), 1)
})

test('keeps the protected body when every opening invents factual values', async t => {
  const body = 'Ari is in Harrisburg today.\n\nDirect contact: 202-555-0142. Reference number: 713.'
  const fetch = mockOpening(t, 'Ari in Reading is available at 9:30 PM for $900.')
  const copy = await writePostingCopy({ ...reference, body })
  const [opening, ...details] = copy.body.split('\n\n')
  assert.match(opening, /Ari in Reading/)
  assert.doesNotMatch(opening, /9:30|900/)
  assert.equal(details.join('\n\n'), body.replace('in Harrisburg today', 'in Reading today'))
  assert.equal(copy.openingFromReference, true)
  assert.equal(fetch.mock.callCount(), 3)
})

test('updates the city when the reference introduction continues with a verb', async t => {
  const body = 'Ari in Harrisburg is ready to meet. Tell us how long you would like the visit to last.\n\n' +
    'Contact 202-555-0142. $125 for 45 minutes, from 5:30 PM.\nhttps://example.test/Harrisburg?slot=3'
  const fetch = mockOpening(t, 'For Ari in Reading, include how long you want the visit to last when you get in touch.')
  const copy = await writePostingCopy({ ...reference, body })
  assert.match(copy.title, /Ari in Reading/)
  assert.equal(copy.body.split('\n\n').slice(1).join('\n\n'), body.replace('Ari in Harrisburg is', 'Ari in Reading is'))
  assert.equal(copy.protectedSource, true)
  assert.equal(fetch.mock.callCount(), 1)
})

test('updates posting-city greetings and later introductions while keeping original facts', async t => {
  const body = 'Hey Harrisburg, please read carefully.\n\n' +
    'Share your preferred date and time. I’m currently in Harrisburg today.\n\n' +
    'The original ad was shared in Harrisburg. Contact 202-555-0142 or ari@harrisburg.example.\n' +
    'https://example.test/Harrisburg?slot=3\n$125 for 45 minutes, from 5:30 PM. Reference 713.'
  const fetch = mockOpening(t, 'Ari in Reading is available at 9:30 PM for $900.')
  const copy = await writePostingCopy({ ...reference, body })
  const [opening, ...details] = copy.body.split('\n\n')
  assert.match(copy.title, /Ari in Reading/)
  assert.match(opening, /Ari in Reading/)
  assert.doesNotMatch(opening, /9:30|900/)
  assert.equal(details.join('\n\n'), body.replace('Hey Harrisburg', 'Hey Reading').replace('in Harrisburg today', 'in Reading today'))
  assert.equal(copy.protectedSource, true)
  assert.equal(fetch.mock.callCount(), 3)
})

test('leaves city-specific availability intact and explains a conflict with the target city', async t => {
  const fetch = mockOpening(t, '')
  const body = 'Ari is available only in Harrisburg. Contact 202-555-0142.'
  await assert.rejects(writePostingCopy({ ...reference, body }), /limits availability to Harrisburg.*covers Reading/)
  assert.equal(fetch.mock.callCount(), 0)
})
