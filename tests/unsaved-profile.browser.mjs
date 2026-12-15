import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

// Opt-in test. Use the real Windows connector, an isolated browser, and a site absent from Website Master.
const root = '/' + randomUUID()
const receipt = 'Your profile has been saved.'
const fields = [
  ['name', 'Name', 'Credit this performer as', '<input name="name" required>'],
  ['age', 'Age', 'Current age in whole years', '<input name="age" type="number" min="18" required>'],
  ['sex', 'Sex', 'How should we record your gender?', '<select name="sex" required><option value="">Choose</option><option value="F">Female</option><option value="M">Male</option></select>'],
  ['profession', 'Profession', 'Your primary role in the industry', '<select name="profession" required><option value="">Choose</option><option value="female-role">Actress</option><option value="male-role">Actor</option></select>'],
  ['location', 'Location', 'City you normally work from', '<input name="location" required>'],
  ['languages', 'Languages', 'Languages you can perform in', '<input name="languages" required>'],
  ['skills', 'Special Skills', 'Extra performance abilities', '<input name="skills" required>'],
  ['bio', 'Bio', 'Introduce yourself to our casting team', '<textarea name="bio" required></textarea>'],
  ...[
    ['headshot', 'Headshot', 'Face close-up photo'],
    ['portrait', 'Portrait', 'Upper-body photo (waist up)'],
    ['full-length', 'Full-Length Photo', 'Head-to-toe photograph'],
  ].map(([id, label, alternate]) => [id, label, alternate, `<input name="${id}" type="file" accept="image/jpeg" required>`]),
]
const layouts = ['standard', 'alternate']
const alternateName = id => 'slot-' + (fields.findIndex(field => field[0] === id) + 1)
const uploads = []
const server = createServer(async (request, response) => {
  const layout = layouts.find(name => request.url === `${root}/${name}`)
  if (request.method === 'POST' && layout) {
    const data = await new Response(request, { headers: { 'content-type': request.headers['content-type'] } }).formData()
    const receiptUrl = `${root}/receipts/${randomUUID()}`
    uploads.push({ layout, data, receiptUrl })
    return response.writeHead(303, { Location: receiptUrl }).end()
  }
  response.setHeader('Content-Type', 'text/html; charset=utf-8')
  if (uploads.some(upload => upload.receiptUrl === request.url)) return response.end(`<main><h1>${receipt}</h1></main>`)
  if (!layout) return response.writeHead(404).end()
  const controls = layout === 'alternate' ? [...fields].reverse() : fields
  return response.end('<!doctype html><title>Independent casting directory</title><main><h1>Create a performer profile</h1><p>Office hours end at 18:40 UTC.</p>' +
    '<form method="post" enctype="multipart/form-data">' + controls.map(([id, label, alternate, input]) => {
      const control = layout === 'alternate' ? input.replace(/name="[^"]+"/, `name="${alternateName(id)}"`) : input
      return `<p><label>${layout === 'alternate' ? alternate : label} ${control}</label></p>`
    }).join('') + '<button>Submit profile</button></form></main>')
})

const extension = resolve('dist')
let browser
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://localhost:${server.address().port}${root}`
  browser = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension] })
  const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker')
  await worker.evaluate(() => chrome.storage.local.set({ aiProvider: 'local' }))
  const popup = browser.pages()[0]
  await popup.goto(worker.url().replace('background.js', 'popup.html'))
  const settings = await browser.newPage()
  await settings.goto('chrome://extensions')
  await settings.evaluate(id => chrome.developerPrivate.addHostPermission(id, 'http://localhost/*'), new URL(worker.url()).hostname)
  await settings.close()
  await popup.evaluate(() => new Promise(resolve => {
    function ready() {
      chrome.storage.onChanged.removeListener(change)
      resolve()
    }
    function change(changes, area) {
      if (area === 'local' && changes.castingProfilesInstalled?.newValue) ready()
    }
    chrome.storage.onChanged.addListener(change)
    chrome.storage.local.get('castingProfilesInstalled').then(data => { if (data.castingProfilesInstalled) ready() })
  }))
  const inference = []
  await worker.evaluate(() => {
    const connect = chrome.runtime.connectNative.bind(chrome.runtime)
    chrome.runtime.connectNative = name => {
      const port = connect(name)
      const send = port.postMessage.bind(port)
      port.postMessage = message => {
        const input = JSON.parse(message.messages[1].content)
        const type = input.fields ? 'fields' : input.profiles?.some(profile => profile.fields) ? 'question' : input.sites ? 'chat' : undefined
        if (type) port.onMessage.addListener(reply => {
          if (typeof reply.content === 'string') console.log('live-inference:' + type)
        })
        send(message)
      }
      return port
    }
  })
  worker.on('console', message => {
    if (message.text().startsWith('live-inference:')) inference.push(message.text().split(':')[1])
  })
  const siteRecords = () => worker.evaluate(async () => Object.entries(await chrome.storage.local.get(null))
    .filter(([key]) => key.startsWith('website:')).map(([, value]) => value.url))
  async function ask(text) {
    const messages = popup.locator('.chat-message.user')
    const next = messages.nth(await messages.count())
    await popup.getByLabel('Message', { exact: true }).fill(text)
    await popup.getByRole('button', { name: 'Send', exact: true }).click()
    await next.waitFor()
    await popup.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'hidden', timeout: 390000 })
    return popup.locator('.chat-message.assistant').last().innerText()
  }
  assert.ok((await siteRecords()).every(url => !url.startsWith(base)))
  assert.match(await ask('how many profile we have'), /\d+ saved profiles/i)
  assert.match(await ask('can you please provide names'), /Arjun Khanna/)
  const savedSites = await siteRecords()
  const websiteCount = new RegExp(`\\b${savedSites.length} saved websites\\b`, 'i')
  assert.match(await ask('how many website we have'), websiteCount)
  const siteNames = await ask('can you please provide names')
  for (const url of savedSites) assert.ok(siteNames.includes(url), siteNames)
  assert.doesNotMatch(siteNames, /Arjun Khanna/)
  assert.match(await ask('how many websites have we saved?'), websiteCount)
  for (const question of ['name of that profiles', 'i need saved profiles names', 'Can you please provide me a list with names and all?']) {
    const answer = await ask(question)
    for (const name of ['Anika Rao', 'Dev Narayanan', 'Kavya Menon', 'Rohan Bedi']) assert.ok(answer.includes(name), answer)
    assert.equal(await popup.getByRole('button', { name: 'Run workflow' }).count(), 0)
  }
  const websiteReply = await ask(`When do office hours end on ${base}/standard?`)
  if (!websiteReply.includes('18:40')) {
    const permission = popup.getByRole('region', { name: 'Website access' })
    assert.ok((await permission.innerText()).includes(base + '/standard'), websiteReply)
    await permission.getByRole('button', { name: 'Read website', exact: true }).click()
    await popup.locator('.chat-message.assistant').last().filter({ hasText: /18:40/ }).waitFor({ timeout: 390000 })
  }
  assert.ok(inference.includes('question'))
  assert.equal(uploads.length, 0)
  assert.ok((await siteRecords()).every(url => !url.startsWith(base)))
  console.log('FreeLLMAPI answered the exact catalog follow-ups and read the live website without starting a submission.')
  const workflows = [
    { layout: 'standard', slug: 'anika-rao' },
    { layout: 'alternate', slug: 'dev-narayanan' },
    { layout: 'standard', slug: 'anika-rao', draft: true },
    { layout: 'alternate', slug: 'rohan-bedi', repeat: true },
  ]
  for (const [index, { layout, slug, draft, repeat }] of workflows.entries()) {
    await popup.getByRole('button', { name: 'New chat', exact: true }).click()
    await popup.getByText('What would you like to do?', { exact: true }).waitFor()
    const profile = await popup.evaluate(async slug => {
      const key = 'template:casting-' + slug
      const records = await chrome.storage.local.get(null)
      if (!records[key]) throw new Error('Missing ' + key + '. Saved templates: ' + Object.keys(records).filter(key => key.startsWith('template:')).join(', '))
      return records[key]
    }, slug)
    const url = `${base}/${layout}`
    const start = inference.length
    const label = popup.getByLabel('Message', { exact: true })
    await label.fill(draft ? `Fill a draft for ${profile.name} at ${url}` : `Submit ${profile.name} to ${url}`)
    await popup.getByRole('button', { name: 'Send', exact: true }).click()
    const reply = popup.locator('.chat-message.assistant').first()
    await reply.waitFor({ timeout: 390000 })
    const run = popup.getByRole('button', { name: 'Run workflow' })
    assert.equal(await run.count(), 1, await reply.innerText())
    assert.equal(await popup.getByRole('button', { name: 'Schedule', exact: true }).count(), 1)
    assert.match(await popup.locator('.chat-plan').innerText(), new RegExp(`${profile.name} · ${draft ? 'Fill for review' : 'Fill and submit'}`))
    assert.ok((await popup.locator('.chat-plan').innerText()).includes(url))
    assert.equal(uploads.length, index, 'The site received the form before Run workflow')
    await run.click()
    const row = popup.getByRole('article', { name: profile.name })
    await row.waitFor({ timeout: 12000 }).catch(async error => { throw new Error(await popup.locator('.chat-panel').innerText(), { cause: error }) })
    await popup.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'hidden', timeout: 210000 })
    if (draft) {
      assert.equal(await row.getByText('Draft ready', { exact: true }).count(), 1, await row.innerText())
      assert.equal(uploads.length, index)
      const tabs = await worker.evaluate(async () => (await chrome.tabs.query({})).map(tab => tab.id))
      const modelReplies = inference.length
      await label.fill(`Please submit the form for ${profile.name}`)
      await popup.getByRole('button', { name: 'Send', exact: true }).click()
      await popup.getByRole('region', { name: 'Submit filled form' }).getByRole('button', { name: 'Submit form', exact: true }).click()
      await row.getByText('Submitted', { exact: true }).waitFor({ timeout: 15000 })
      assert.equal(inference.length, modelReplies, 'The existing draft was remapped')
      assert.deepEqual(await worker.evaluate(async () => (await chrome.tabs.query({})).map(tab => tab.id)), tabs)
    }
    assert.equal(uploads.length, index + 1, await row.innerText())
    const { data, layout: receivedLayout, receiptUrl } = uploads[index]
    assert.equal(receivedLayout, layout)
    assert.equal([...data.keys()].length, fields.length)
    for (const { id, type, value } of profile.fields) {
      const actual = data.get(layout === 'alternate' ? alternateName(id) : id)
      if (type === 'Image') {
        const filename = `${slug}-${id}.jpg`
        assert.equal(actual?.name, filename)
        assert.equal(actual.type, 'image/jpeg')
        assert.deepEqual(Buffer.from(await actual.arrayBuffer()), await readFile(resolve('public/casting', filename)))
      } else {
        assert.equal(actual, { Female: 'F', Male: 'M', Actress: 'female-role', Actor: 'male-role' }[value] ?? value, id)
      }
    }
    if (index < 2) assert.ok(inference.slice(start).includes('chat'), 'No live FreeLLMAPI reply for the unsaved destination')
    assert.ok(inference.slice(start).includes('fields'), 'No live FreeLLMAPI reply for field mapping')
    assert.equal(await row.getByText('Submitted', { exact: true }).count(), 1, await row.innerText())
    assert.equal(await row.getByText(receipt, { exact: true }).count(), 1)
    const saved = await worker.evaluate(async url => Object.entries(await chrome.storage.local.get(null))
      .filter(([key, value]) => key.startsWith('activity:') && value.destinationUrl === url).map(([, value]) => value), url)
    const savedActivity = saved.find(item => item.receipt && new URL(item.receipt.url).pathname === receiptUrl)
    assert.equal(savedActivity?.status, 'Completed')
    assert.equal(savedActivity.attachedImages, 3)
    console.log(`${layout} form received all 8 profile values and 3 original photos for ${profile.name}${repeat ? ' on an approved repeat submission' : ''}.`)
  }
  assert.deepEqual((await siteRecords()).filter(url => url.startsWith(base)).sort(), layouts.map(layout => `${base}/${layout}`).sort())
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
}
