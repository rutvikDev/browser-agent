import assert from 'node:assert/strict'
import { test } from 'node:test'
import { postingTitle, postingTitleName, validPostingTitle } from '../src/assistant/postingTitle.ts'

test('scheduled titles cycle through the available styles without the age restriction symbol', () => {
  const titles = Array.from({ length: 14 }, (_, titleIndex) => postingTitle({ name: 'Ari', city: 'Albany', titleIndex }))
  assert.equal(titles[0], '😍😍Super Sexy Ari in Albany !!😍😍')
  assert.equal(titles[2], '🔥🔥Wild & Hot Ari in Albany !!🔥🔥')
  assert.equal(titles[5], '❤️‍🔥❤️‍🔥Seductive Diva Ari in Albany !!❤️‍🔥❤️‍🔥')
  assert.equal(titles[12], '💋💋Sultry & Sensual Ari in Albany !!💋💋')
  assert.equal(new Set(titles).size, 13)
  assert.equal(titles[13], titles[0])
  assert(titles.every(title => !title.includes('🔞')))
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
