import assert from 'node:assert/strict'
import { test } from 'node:test'
import { postingTitle, postingTitleName, sanitizePostingTitle, validPostingTitle } from '../src/assistant/postingTitle.ts'

test('scheduled titles cycle through all thirteen styles without the 18+ emoji', () => {
  const titles = Array.from({ length: 14 }, (_, titleIndex) => postingTitle({ name: 'Ari', city: 'Albany', titleIndex }))
  assert.equal(titles[0], '😍😍Super Sexy Ari in Albany !!😍😍')
  assert.equal(titles[2], '🔥🔥Wild & Hot Ari in Albany !!🔥🔥')
  assert.equal(titles[5], '❤️‍🔥❤️‍🔥Seductive Diva Ari in Albany !!❤️‍🔥❤️‍🔥')
  assert.equal(titles[7], '💦💦Desire Queen Ari in Albany !!💦💦')
  assert.equal(titles[12], '💋💋Sultry & Sensual Ari in Albany !!💋💋')
  assert.equal(new Set(titles).size, 13)
  assert.equal(titles[13], titles[0])
  assert(titles.every(title => !title.includes('🔞')))
  assert(titles.every(title => validPostingTitle(title, 'Ari', 'Albany')))
  assert(titles.every(title => !validPostingTitle(title, 'Ari', 'Troy')))
  assert(titles.every(title => postingTitleName(title) === 'Ari'))
})

test('sanitizePostingTitle removes only the 18+ emoji and extra spaces while preserving other emojis and text', () => {
  assert.equal(sanitizePostingTitle('🔞🔞Tempting Beauty Ari in Albany !!🔞🔞'), 'Tempting Beauty Ari in Albany !!')
  assert.equal(sanitizePostingTitle('😍 🔞\uFE0F Super   Sexy 🔞 Ari in Albany!! 💋'), '😍 Super Sexy Ari in Albany!! 💋')
  assert.equal(sanitizePostingTitle('🔥Wild & Hot Ari in Albany !!🔥'), '🔥Wild & Hot Ari in Albany !!🔥')
  assert.equal(sanitizePostingTitle('❤️‍🔥💋💦😈😘🥵😍'), '❤️‍🔥💋💦😈😘🥵😍')
})

test('postingTitle and validPostingTitle enforce 18+ emoji removal across model names, cities, and legacy patterns', () => {
  const generated = postingTitle({ name: '🔞Ari🔞', city: 'Albany 🔞\uFE0F', titleIndex: 0 })
  assert.equal(generated, '😍😍Super Sexy Ari in Albany !!😍😍')
  assert.equal(validPostingTitle('🔞😍😍Super Sexy Ari in Albany !!😍😍', 'Ari', 'Albany'), false)
  assert.equal(validPostingTitle('😍 Sexy Ari in Albany today! 😍', 'Ari', 'Albany'), true)
  assert.equal(validPostingTitle('😍 🔞 Sexy Ari in Albany today! 😍', 'Ari', 'Albany'), false)
})

test('a shorter style fits a long location without changing it', () => {
  const city = 'A'.repeat(65)
  const title = postingTitle({ name: 'Ari', city, titleIndex: 5 })
  assert(title.length <= 100)
  assert(title.includes(`Ari in ${city} !!`))
  assert.throws(() => postingTitle({ name: 'Ari', city: 'A'.repeat(100) }), /do not fit a template title/)
})
