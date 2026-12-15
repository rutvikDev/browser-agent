import assert from 'node:assert/strict'
import { test } from 'node:test'
import { postingTitle, postingTitleName, validPostingTitle } from '../src/assistant/postingTitle.ts'

test('scheduled titles cycle through all fourteen styles with the requested name and location', () => {
  const titles = Array.from({ length: 15 }, (_, titleIndex) => postingTitle({ name: 'Ari', city: 'Albany', titleIndex }))
  assert.equal(titles[0], '😍😍Super Sexy Ari in Albany !!😍😍')
  assert.equal(titles[2], '🔥🔥Wild & Hot Ari in Albany !!🔥🔥')
  assert.equal(titles[5], '❤️‍🔥❤️‍🔥Seductive Diva Ari in Albany !!❤️‍🔥❤️‍🔥')
  assert.equal(titles[7], '🔞🔞Tempting Beauty Ari in Albany !!🔞🔞')
  assert.equal(titles[13], '💋💋Sultry & Sensual Ari in Albany !!💋💋')
  assert.equal(new Set(titles).size, 14)
  assert.equal(titles[14], titles[0])
  assert(titles.every(title => validPostingTitle(title, 'Ari', 'Albany')))
  assert(titles.every(title => !validPostingTitle(title, 'Ari', 'Troy')))
  assert(titles.every(title => postingTitleName(title) === 'Ari'))
})

test('a shorter style fits a long location without changing it', () => {
  const city = 'A'.repeat(65)
  const title = postingTitle({ name: 'Ari', city, titleIndex: 5 })
  assert(title.length <= 100)
  assert(title.includes(`Ari in ${city} !!`))
  assert.throws(() => postingTitle({ name: 'Ari', city: 'A'.repeat(100) }), /do not fit a template title/)
})
