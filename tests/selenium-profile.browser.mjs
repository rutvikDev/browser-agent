import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

// Opt-in test against Selenium's public demo with the registered Windows FreeLLMAPI connector.
const url = 'https://www.selenium.dev/selenium/web/web-form.html'
const extension = resolve('dist')
const browser = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true,
  args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension] })
try {
  const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker')
  await worker.evaluate(() => chrome.storage.local.set({ aiProvider: 'local' }))
  const popup = browser.pages()[0]
  await popup.goto(worker.url().replace('background.js', 'popup.html'))
  const settings = await browser.newPage()
  await settings.goto('chrome://extensions')
  await settings.evaluate(id => chrome.developerPrivate.addHostPermission(id, 'https://www.selenium.dev/*'), new URL(worker.url()).hostname)
  await settings.close()

  const submitRequests = []
  browser.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/submitted-form.html')) submitRequests.push(request)
  })
  let fieldReplies = 0
  worker.on('console', message => { if (message.text() === 'live-field-reply') fieldReplies++ })
  await worker.evaluate(() => {
    const connect = chrome.runtime.connectNative.bind(chrome.runtime)
    chrome.runtime.connectNative = name => {
      const port = connect(name)
      const send = port.postMessage.bind(port)
      port.postMessage = message => {
        if (JSON.parse(message.messages[1].content).fields) {
          port.onMessage.addListener(reply => { if (typeof reply.content === 'string') console.log('live-field-reply') })
        }
        send(message)
      }
      return port
    }
  })

  const profileKey = 'template:casting-anika-rao'
  const photo = await readFile(resolve('public/casting/anika-rao-headshot.jpg'))
  async function send(text) {
    const stop = popup.getByRole('button', { name: 'Stop', exact: true })
    const messages = popup.locator('.chat-message.user')
    const next = messages.nth(await messages.count())
    await popup.getByLabel('Message', { exact: true }).fill(text)
    await popup.getByRole('button', { name: 'Send', exact: true }).click()
    await next.waitFor()
    await stop.waitFor({ state: 'hidden', timeout: 390000 })
    const reply = popup.locator('.chat-message.assistant').last()
    await reply.waitFor()
    return reply.innerText()
  }

  async function run(reply) {
    const plan = popup.locator('.chat-plan')
    assert.equal(await plan.count(), 1, reply)
    assert.match(await plan.innerText(), /Anika Rao/)
    assert.ok((await plan.innerText()).includes(url))
    const pageOpened = browser.waitForEvent('page')
    const repliesBefore = fieldReplies
    await popup.getByRole('button', { name: 'Run workflow', exact: true }).click()
    const page = await pageOpened
    const row = popup.getByRole('article', { name: 'Anika Rao' })
    await row.locator('.badge').filter({ hasText: /^(Draft ready|Submitted|Needs review|Failed|Stopped)$/ }).waitFor({ timeout: 390000 })
    assert.equal(await row.getByText('Draft ready', { exact: true }).count(), 1, await row.innerText())
    assert.match(await row.innerText(), /only the file name/i)
    assert.equal(page.url(), url)
    const values = await page.evaluate(async () => {
      const form = document.querySelector('form')
      const file = form.elements.namedItem('my-file').files[0]
      return { name: form.elements.namedItem('my-text').value, bio: form.elements.namedItem('my-textarea').value,
        password: form.elements.namedItem('my-password').value, date: form.elements.namedItem('my-date').value,
        filename: file?.name, bytes: file && Array.from(new Uint8Array(await file.arrayBuffer())) }
    })
    const profile = await worker.evaluate(async key => (await chrome.storage.local.get(key))[key], profileKey)
    assert.equal(values.name, profile.fields.find(field => field.id === 'name').value)
    assert.equal(values.bio, profile.fields.find(field => field.id === 'bio').value)
    assert.equal(values.password, '')
    assert.equal(values.date, '')
    assert.equal(values.filename, 'anika-rao-headshot.jpg')
    assert.deepEqual(Buffer.from(values.bytes), photo)
    assert.ok(fieldReplies > repliesBefore, 'No live FreeLLMAPI field mapping response')
    assert.equal(page.url(), url, 'The draft was submitted before approval')
    return { page, values }
  }

  const clarification = await send(`${url} upload ankita`)
  assert.match(clarification, /profile/i)
  assert.doesNotMatch(clarification, /photo named|photo name to upload/i)
  const first = await run(await send('anika'))
  assert.equal(submitRequests.length, 0)

  async function submit(prompt, { page, values }, editedName = values.name) {
    const before = submitRequests.length
    const tabs = await worker.evaluate(async () => (await chrome.tabs.query({})).map(tab => tab.id))
    const beforeAi = fieldReplies
    const reply = await send(prompt)
    const preview = popup.getByRole('region', { name: 'Submit filled form' })
    assert.equal(await preview.count(), 1, reply)
    assert.match(await preview.innerText(), /Anika Rao/)
    assert.match(await preview.innerText(), /filename/i)
    assert.equal(submitRequests.length, before, 'The form submitted without approval')
    await preview.getByRole('button', { name: 'Submit form', exact: true }).click()
    await page.waitForURL('**/submitted-form.html?*')
    await page.getByRole('heading', { name: 'Form submitted', exact: true }).waitFor()
    await popup.getByText(/website confirmed the form submission/i).last().waitFor()
    assert.equal(fieldReplies, beforeAi, 'The existing draft was remapped')
    assert.equal(submitRequests.length, before + 1)
    assert.deepEqual(await worker.evaluate(async () => (await chrome.tabs.query({})).map(tab => tab.id)), tabs)
    const request = submitRequests.at(-1)
    const params = new URL(request.url()).searchParams
    assert.equal(request.method(), 'GET')
    assert.equal(request.postData(), null)
    assert.equal(params.get('my-text'), editedName)
    assert.equal(params.get('my-textarea'), values.bio)
    assert.equal(params.get('my-file'), values.filename)
    assert.equal(params.get('my-password'), '')
  }

  await submit('can you please submit the form', first)
  assert.match(await send('Can you please submit that form as well'), /already submitted/i)
  assert.match(await send('Please submit that casting-tara-noronha draft form'), /no matching filled form/i)
  assert.equal(submitRequests.length, 1)

  const second = await run(await send(`open ${url} and upload Anika Rao`))
  const editedName = 'Anika Rao (demo review)'
  await second.page.locator('#my-text-id').fill(editedName)
  await submit('Can you please submit that casting-anika-rao deaft form', second, editedName)
  console.log('Submitted both Selenium drafts in their original tabs, including an edit. Selenium confirmed both and received the expected fields and filename once each.')
} finally {
  await browser.close()
}
