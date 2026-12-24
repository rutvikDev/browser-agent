import assert from 'node:assert/strict'
import test from 'node:test'
import { isTrystDashboardUrl, isTrystHomepageUrl, isTrystUrl, trystDashboardUrl } from '../src/tryst.ts'

test('trystDashboardUrl points to the exact provided account dashboard', () => {
  assert.equal(trystDashboardUrl, 'https://app.tryst.link/members/providers')
})

test('isTrystUrl matches tryst.link and subdomains and rejects lookalikes', () => {
  assert.equal(isTrystUrl('https://tryst.link/'), true)
  assert.equal(isTrystUrl('https://tryst.link/search'), true)
  assert.equal(isTrystUrl('https://tryst.link/profile'), true)
  assert.equal(isTrystUrl('https://www.tryst.link/example'), true)
  assert.equal(isTrystUrl('https://app.tryst.link/members/providers'), true)
  assert.equal(isTrystUrl('http://sub.tryst.link/page'), true)
  assert.equal(isTrystUrl('https://tryst.link./'), true)

  assert.equal(isTrystUrl('https://example.com/'), false)
  assert.equal(isTrystUrl('https://example.com/tryst.link'), false)
  assert.equal(isTrystUrl('https://tryst.link.example.com/'), false)
  assert.equal(isTrystUrl('https://fake-tryst.link/'), false)
  assert.equal(isTrystUrl('javascript:alert(1)'), false)
  assert.equal(isTrystUrl('not a valid url'), false)
  assert.equal(isTrystUrl(undefined), false)
  assert.equal(isTrystUrl(''), false)
})

test('isTrystHomepageUrl matches only the tryst.link apex or www homepage', () => {
  assert.equal(isTrystHomepageUrl('https://tryst.link/'), true)
  assert.equal(isTrystHomepageUrl('https://tryst.link'), true)
  assert.equal(isTrystHomepageUrl('https://www.tryst.link/'), true)
  assert.equal(isTrystHomepageUrl('https://tryst.link/?ref=nav'), true)
  assert.equal(isTrystHomepageUrl('https://tryst.link./'), true)

  assert.equal(isTrystHomepageUrl('https://app.tryst.link/members/providers'), false)
  assert.equal(isTrystHomepageUrl('https://tryst.link/search'), false)
  assert.equal(isTrystHomepageUrl('https://tryst.link/log_in'), false)
  assert.equal(isTrystHomepageUrl('https://example.com/'), false)
  assert.equal(isTrystHomepageUrl('https://fake-tryst.link/'), false)
  assert.equal(isTrystHomepageUrl('not a valid url'), false)
  assert.equal(isTrystHomepageUrl(''), false)
})

test('isTrystDashboardUrl recognizes only app.tryst.link/members/providers', () => {
  assert.equal(isTrystDashboardUrl('https://app.tryst.link/members/providers'), true)
  assert.equal(isTrystDashboardUrl('https://app.tryst.link/members/providers/'), true)
  assert.equal(isTrystDashboardUrl('https://app.tryst.link/members/providers?tab=overview'), true)
  assert.equal(isTrystDashboardUrl('https://app.tryst.link./members/providers'), true)

  assert.equal(isTrystDashboardUrl('https://tryst.link/'), false)
  assert.equal(isTrystDashboardUrl('https://tryst.link/search'), false)
  assert.equal(isTrystDashboardUrl('https://tryst.link/members/providers'), false)
  assert.equal(isTrystDashboardUrl('https://app.tryst.link/members/other'), false)
  assert.equal(isTrystDashboardUrl('https://fake-tryst.link/members/providers'), false)
  assert.equal(isTrystDashboardUrl('https://example.com/members/providers'), false)
  assert.equal(isTrystDashboardUrl('invalid'), false)
  assert.equal(isTrystDashboardUrl(undefined), false)
})

