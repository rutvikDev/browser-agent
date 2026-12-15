import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

// Opt-in test against the running localhost demo and the real FreeLLMAPI connector.
// The demo stores submissions in the isolated test browser's localStorage.
const url = 'http://localhost:8090/form3-crimson-classifieds.html'
const extension = resolve('dist')
const context = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true,
  args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension] })
try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
  await worker.evaluate(() => chrome.storage.local.set({ aiProvider: 'local' }))
  const popup = context.pages()[0]
  await popup.goto(worker.url().replace('background.js', 'popup.html'))
  const settings = await context.newPage()
  await settings.goto('chrome://extensions')
  await settings.evaluate(id => chrome.developerPrivate.addHostPermission(id, 'http://localhost/*'), new URL(worker.url()).hostname)
  await settings.close()

  let liveMapping = false
  worker.on('console', message => { if (message.text() === 'crimson-live-mapping') liveMapping = true })
  await worker.evaluate(() => {
    const connect = chrome.runtime.connectNative.bind(chrome.runtime)
    chrome.runtime.connectNative = name => {
      const port = connect(name)
      const send = port.postMessage.bind(port)
      port.postMessage = message => {
        if (JSON.parse(message.messages[1].content).fields) {
          port.onMessage.addListener(reply => { if (typeof reply.content === 'string') console.log('crimson-live-mapping') })
        }
        send(message)
      }
      return port
    }
  })
  const submissions = []
  await context.exposeBinding('recordCrimsonSubmission', (_source, payload) => { submissions.push(payload) })
  await context.addInitScript(expectedUrl => {
    if (location.href !== expectedUrl) return
    document.addEventListener('submit', async event => {
      if (event.target.id !== 'crimsonForm') return
      const entries = await Promise.all([...new FormData(event.target)].map(async ([key, item]) => {
        if (typeof item === 'string') return [key, item]
        const hash = await crypto.subtle.digest('SHA-256', await item.arrayBuffer())
        return [key, { filename: item.name, hash: Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('') }]
      }))
      await window.recordCrimsonSubmission(Object.fromEntries(entries))
    }, { capture: true })
  }, url)

  const message = popup.getByLabel('Message', { exact: true })
  await message.fill(`open ${url} and upload Rohan Bedi profile`)
  await popup.getByRole('button', { name: 'Send', exact: true }).click()
  const reply = popup.locator('.chat-message.assistant').first()
  await reply.waitFor({ timeout: 390000 })
  const plan = popup.locator('.chat-plan')
  assert.equal(await plan.count(), 1, await reply.innerText())
  assert.match(await plan.innerText(), /Rohan Bedi · Fill and submit/)
  assert.ok((await plan.innerText()).includes(url))
  assert.equal(submissions.length, 0)
  await popup.getByRole('button', { name: 'Run workflow', exact: true }).click()
  const row = popup.getByRole('article', { name: 'Rohan Bedi' })
  await row.locator('.badge').filter({ hasText: /^(Submitted|Draft ready|Needs review|Failed|Stopped)$/ }).waitFor({ timeout: 390000 })
  assert.equal(await row.getByText('Submitted', { exact: true }).count(), 1, await row.innerText())
  assert.ok(liveMapping, 'No live FreeLLMAPI field mapping response')
  assert.equal(submissions.length, 1)

  const expected = {
    stage_name: 'Rohan Bedi', years_old: '27', identity_sex: 'Male', niche_profession: 'Actor',
    service_area: 'New Delhi', langs: 'Hindi, Punjabi, English', skills_list: 'Sketch comedy, basketball',
    listing_description: 'Performer interested in sketch comedy, short films, and stories about young adulthood.',
  }
  for (const [field, suffix] of [['thumb_headshot', 'headshot'], ['featured_portrait', 'portrait'], ['full_figure_photo', 'full-length']]) {
    const filename = `rohan-bedi-${suffix}.jpg`
    expected[field] = { filename, hash: createHash('sha256').update(await readFile(resolve('public/casting', filename))).digest('hex') }
  }
  const renamedFields = 'companion_moniker' in submissions[0] ? {
    stage_name: 'companion_moniker', years_old: 'age_years', identity_sex: 'bio_sex', niche_profession: 'listing_role',
    service_area: 'serving_city', langs: 'comm_languages', skills_list: 'featured_offerings', listing_description: 'ad_copy_bio',
    thumb_headshot: 'id_headshot_pic', featured_portrait: 'cover_portrait_pic', full_figure_photo: 'full_silhouette_pic',
  } : {}
  assert.deepEqual(submissions[0], Object.fromEntries(Object.entries(expected).map(([field, value]) => [renamedFields[field] ?? field, value])))

  const listings = await context.newPage()
  await listings.goto(url)
  const card = listings.locator('#uploadedAdsContainer .ad-card')
  await card.getByRole('heading', { name: 'Rohan Bedi', exact: true }).waitFor()
  assert.equal(await card.count(), 1)
  assert.equal(await card.locator('img').count(), 3)
  assert.match(await card.innerText(), /New Delhi/)
  const saved = await listings.evaluate(() => JSON.parse(localStorage.getItem('crimsonads_uploaded_profiles_v2') ??
    localStorage.getItem('crimsonads_uploaded_profiles_v1')))
  assert.deepEqual(saved[0].pics.map(photo => photo.name), ['rohan-bedi-headshot.jpg', 'rohan-bedi-portrait.jpg', 'rohan-bedi-full-length.jpg'])
  console.log('The exact Rohan Bedi command submitted once on the live localhost form. All eight values and three original files matched, and the listing reopened with its photos.')
} finally {
  await context.close()
}
