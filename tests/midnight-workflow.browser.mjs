import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

// Opt-in. Uses the localhost demo and live FreeLLMAPI in an isolated Chromium profile.
const url = 'http://localhost:8090/form2-midnight-club.html'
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

  let mappingReplies = 0
  worker.on('console', message => { if (message.text() === 'midnight-live-mapping') mappingReplies++ })
  await worker.evaluate(() => {
    const connect = chrome.runtime.connectNative.bind(chrome.runtime)
    chrome.runtime.connectNative = name => {
      const port = connect(name)
      const send = port.postMessage.bind(port)
      port.postMessage = message => {
        if (JSON.parse(message.messages[1].content).fields) {
          port.onMessage.addListener(reply => { if (typeof reply.content === 'string') console.log('midnight-live-mapping') })
        }
        send(message)
      }
      return port
    }
  })

  const submissions = []
  await context.exposeBinding('recordMidnightSubmission', (_source, payload) => { submissions.push(payload) })
  await context.addInitScript(expectedUrl => {
    if (location.href !== expectedUrl) return
    document.addEventListener('submit', async event => {
      if (event.target.id !== 'midnightForm') return
      const entries = await Promise.all([...new FormData(event.target)].map(async ([key, item]) => {
        if (typeof item === 'string') return [key, item]
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await item.arrayBuffer()))
        return [key, { filename: item.name, hash: Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') }]
      }))
      await window.recordMidnightSubmission(Object.fromEntries(entries))
    }, { capture: true })
  }, url)

  const message = popup.getByLabel('Message', { exact: true })
  const send = async text => {
    const messages = popup.locator('.chat-message.user')
    const next = messages.nth(await messages.count())
    await message.fill(text)
    await popup.getByRole('button', { name: 'Send', exact: true }).click()
    await next.waitFor()
  }
  const run = popup.getByRole('button', { name: 'Run workflow', exact: true })
  const schedule = popup.getByRole('button', { name: 'Schedule', exact: true })
  const expectPlan = async target => {
    await popup.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'hidden', timeout: 390000 })
    assert.equal(await run.count(), 1, await popup.locator('.chat-panel').innerText())
    const plan = popup.locator('.chat-plan').filter({ has: popup.getByRole('heading', { name: 'Proposed workflow', exact: true }) })
    assert.match(await plan.innerText(), /Arjun Khanna · Fill and submit/)
    assert.ok((await plan.innerText()).includes(target))
    assert.equal(await schedule.count(), 1)
  }
  const assertNoForm = async () => {
    assert.equal(submissions.length, 0)
    assert.ok(!(await worker.evaluate(async target => (await chrome.tabs.query({})).some(tab => tab.url === target), url)))
  }

  await send(`pick arjun and upload them into the ${url}`)
  await expectPlan(url)
  await assertNoForm()
  await send('okay submit them')
  await popup.getByText('Your workflow is ready. Choose Run workflow or Schedule.', { exact: true }).waitFor()
  await expectPlan(url)
  await assertNoForm()
  await run.click()
  const job = popup.getByRole('article', { name: 'Arjun Khanna' })
  await job.locator('.badge').filter({ hasText: /^(Submitted|Draft ready|Needs review|Failed|Stopped)$/ }).waitFor({ timeout: 390000 })
  assert.equal(await job.getByText('Submitted', { exact: true }).count(), 1, await job.innerText())
  assert.match(await job.innerText(), /Submitted MidnightStage Data/)
  assert.ok(mappingReplies > 0, 'The live model did not map the form')
  assert.equal(submissions.length, 1)

  const expected = {
    profile_name: 'Arjun Khanna', age: '31', gender: 'Male', occupation: 'Actor', location: 'Chandigarh',
    languages: 'Punjabi, Hindi, English', talents: 'Improvisation, stage combat',
    bio: 'Stage and screen performer who enjoys physical comedy and character-led action roles.',
  }
  for (const [field, suffix] of [['avatar_image', 'headshot'], ['portrait_image', 'portrait'], ['full_body_image', 'full-length']]) {
    const filename = `arjun-khanna-${suffix}.jpg`
    expected[field] = { filename, hash: createHash('sha256').update(await readFile(resolve('public/casting', filename))).digest('hex') }
  }
  const renamedFields = 'talent_handle' in submissions[0] ? {
    profile_name: 'talent_handle', age: 'current_age', gender: 'sex_category', occupation: 'performer_title',
    location: 'home_base_city', languages: 'languages_spoken_list', talents: 'niche_skills', bio: 'profile_summary',
    avatar_image: 'face_thumbnail', portrait_image: 'editorial_portrait', full_body_image: 'standing_full_img',
  } : {}
  assert.deepEqual(submissions[0], Object.fromEntries(Object.entries(expected).map(([field, value]) => [renamedFields[field] ?? field, value])))
  const listings = await context.newPage()
  await listings.goto(url)
  const card = listings.locator('article.profile-item')
  await card.getByRole('heading', { name: 'Arjun Khanna', exact: true }).waitFor()
  assert.equal(await card.count(), 1)
  assert.equal(await card.locator('img').count(), 3)
  await listings.close()
  console.log('The exact Arjun prompt offered Run workflow and Schedule, then submitted all eight saved values and three original files once.')

  await send('Please get Arjun’s profile published on this page.')
  await expectPlan(url)
  await send('pick arjun and post that prodile in this website')
  await expectPlan(url)
  await schedule.click()
  await popup.getByRole('heading', { name: 'Schedule workflow', exact: true }).waitFor()
  await popup.getByLabel('Run 1', { exact: true }).fill('2037-02-12T11:45')
  await popup.getByRole('button', { name: 'Save schedules', exact: true }).click()
  const cancelSchedule = popup.getByRole('button', { name: 'Cancel schedule', exact: true })
  await cancelSchedule.waitFor()
  assert.equal(submissions.length, 1)
  await cancelSchedule.click()
  await cancelSchedule.waitFor({ state: 'hidden' })

  const probe = createServer()
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
  const unavailable = `http://localhost:${probe.address().port}/offline-test`
  await new Promise(resolve => probe.close(resolve))
  await send(`pick arjun and upload them into the ${unavailable}`)
  await expectPlan(unavailable)
  await run.click()
  await job.getByText(/Check that the local server is running and that the port and form URL are correct/).waitFor({ timeout: 35000 })
    .catch(async error => { throw new Error(await popup.locator('.chat-panel').innerText(), { cause: error }) })
  assert.equal(submissions.length, 1)
  console.log('The same website could be scheduled, and an unreachable form URL gave a server and port error.')
} finally {
  await context.close()
}
