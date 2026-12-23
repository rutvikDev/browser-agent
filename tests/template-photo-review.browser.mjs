import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'

const extension = resolve('dist')
const context = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true,
  args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension,
    '--host-resolver-rules=MAP skipthegames.com ~NOTFOUND'] })

try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
  const timezone = 'America/New_York'
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, dateStyle: 'short' }).format(new Date())
  const feed = { timezone, from: today, to: today, schedules: [
    { model: { id: 1, name: 'Mina' }, date: today, location: 'Harrisburg' },
    { model: { id: 2, name: 'Nora' }, date: today, location: 'Albany' },
    { model: { id: 3, name: 'Cara' }, date: today, location: 'Albany' },
  ] }
  await worker.evaluate(feed => chrome.storage.local.set({ 'model-schedule-result': { feed, checkedAt: Date.now(), templateIds: {
    '["2","albany"]': [22],
    '["3","albany"]': [24, 23],
  }, templateCities: { 22: ['Albany', 'Clifton Park'] } } }), feed)

  const extraPhotos = await worker.evaluate(async () => {
    async function colorFile(color, name) {
      const canvas = new OffscreenCanvas(12, 12)
      const context = canvas.getContext('2d')
      context.fillStyle = color
      context.fillRect(0, 0, 12, 12)
      return new File([await canvas.convertToBlob()], name, { type: 'image/png' })
    }
    const colors = ['red', 'grey', 'green', 'tan', 'blue', 'purple']
    const photos = await Promise.all(colors.map(async (color, index) => {
      const file = await colorFile(color, `${index + 1}.png`)
      return { file, path: `Model pics/Mina/${file.name}` }
    }))
    for (let index = 1; index <= 10; index++) {
      const file = await colorFile(`rgb(${index * 13}, 160, 30)`, `Portrait ${index}.png`)
      photos.push({ file, path: `Model pics/Mina/${file.name}` })
    }
    for (const [index, color] of ['violet', 'lime'].entries()) {
      const file = await colorFile(color, `${index + 1}.png`)
      photos.push({ file, path: `Model pics/Nora/${file.name}` })
    }
    photos.push({ file: await colorFile('black', 'id-library.png'), path: 'Model pics/Mina/id-library.png' })
    photos.push({ file: await colorFile('white', 'Cara portrait.png'), path: 'Model pics/Cara/Cara portrait.png' })
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('smart-browser-media', 2)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' })
        if (!db.objectStoreNames.contains('modelPhotos')) db.createObjectStore('modelPhotos')
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise((resolve, reject) => {
      const transaction = database.transaction('modelPhotos', 'readwrite')
      transaction.objectStore('modelPhotos').put({ name: 'Model pics', photos }, ['folder'])
      transaction.oncomplete = resolve
      transaction.onabort = () => reject(transaction.error)
    })
    database.close()
    return Promise.all(['orange', 'cyan'].map(async color => Array.from(new Uint8Array(await (await colorFile(color, color + '.png')).arrayBuffer()))))
  })

  const page = context.pages()[0]
  await page.goto(worker.url().replace('background.js', 'index.html'))
  await page.evaluate(() => {
    const listUrl = 'https://skipthegames.com/account/all_templates'
    const tabs = new Map([[1000, { id: 1000, url: listUrl, status: 'complete' }]])
    const existing = [
      { id: 21, title: 'Mina in Poughkeepsie', edit: 'https://skipthegames.com/account/edit_template?template_id=21' },
      { id: 22, title: 'Nora in Albany', edit: 'https://skipthegames.com/account/edit_template?template_id=22' },
      { id: 23, title: 'Cara in Albany' },
      { id: 24, title: 'Cara visiting Albany' },
    ]
    const body = { key: 'body', name: 'body', label: 'Post body', type: 'textarea', group: '', value: '$125 for 45 minutes.' }
    const location = { key: 'location', name: 'location', label: 'Your location', type: 'text', group: '' }
    let nextId = 0
    globalThis.photoTest = { uploads: [], opened: [], listScans: [], schedules: [], canReadCities: false, openTabs: () => [...tabs.values()] }
    chrome.permissions.contains = async () => true
    chrome.tabs.create = async ({ url }) => {
      const tab = { id: ++nextId, url, status: 'complete' }
      tabs.set(tab.id, tab)
      globalThis.photoTest.opened.push(url)
      return tab
    }
    chrome.tabs.get = async id => tabs.get(id)
    chrome.tabs.update = async id => tabs.get(id)
    chrome.tabs.remove = async id => { tabs.delete(id) }
    chrome.scripting.executeScript = async ({ target, args = [] }) => {
      const [request, data] = args
      let result = false
      const tab = tabs.get(target.tabId)
      if (args.length === 0 && tab?.url === listUrl) {
        result = { entries: existing.map((entry, rowIndex) => ({
          ...entry, rowIndex, neverPosted: true, hasScheduleControl: true,
          scheduleUrl: `https://skipthegames.com/account/schedule?template_id=${entry.id}`,
        })) }
      } else if (Array.isArray(request)) {
        globalThis.photoTest.schedules.push(target.tabId)
        tab.url = listUrl
        result = { finalSlots: request.length, clicksPerformed: 0, filled: request.length, unmatched: [], published: true }
      } else if (typeof request === 'boolean') {
        globalThis.photoTest.listScans.push(args)
        result = existing
      } else if (typeof data === 'string' && data.startsWith('data:image/jpeg;base64,')) {
        const tab = tabs.get(target.tabId)
        globalThis.photoTest.uploads.push({ data, cities: tab.cities })
        result = 'attached'
      } else if (request === 'draft') {
        const isNora = tab.cities?.includes('Albany') && args[1].normalize('NFKC').includes('Nora')
        if (isNora && args[3]) {
          tab.url = 'https://skipthegames.com/account/create_your_post/proofread?cache_id=501'
          result = null
        } else result = 'Stopped before creating a template in the photo test.'
      } else if (request === 'proofread' && tab.url.endsWith('cache_id=501')) {
        if (args[3]) {
          existing.push({ id: 25, title: args[1] })
          globalThis.photoTest.savedTabId = tab.id
          tab.pendingUrl = 'https://skipthegames.com/template-saved'
          setTimeout(() => {
            tab.pendingUrl = undefined
            tab.url = 'https://skipthegames.com/account/template/receipt?template_id=25'
          }, 450)
        }
        result = null
      } else if (request?.mode === 'readPostingCities') {
        result = globalThis.photoTest.canReadCities && tab?.url === existing[1].edit
          ? { postingCities: ['Troy (NY)', 'Saratoga', 'Albany', 'Clifton Park', 'Schenectady'] } : {}
      } else if (request?.mode === 'read') {
        result = { draft: { title: existing.find(entry => entry.edit === tab?.url).title, fields: [body] } }
      } else if (request?.mode === 'inspect') {
        result = { controls: [body, location], locationKey: location.key }
      } else if (request?.mode === 'availableLocations') {
        result = { availableCities: request.cities }
      } else if (request?.mode === 'location') {
        const cities = request.cities.map(place => place.city)
        tabs.get(target.tabId).cities = cities
        result = { postingCities: cities }
      } else if (request?.mode) result = {}
      return [{ result }]
    }

  })

  const firstPreview = page.getByRole('list', { name: 'Photos for Template 1 for Mina in Harrisburg' })
  const secondPreview = page.getByRole('list', { name: 'Photos for Template 2 for Mina in Harrisburg' })
  const previewBytes = slot => slot.getByRole('img').evaluateAll(async images => Promise.all(images.map(async img => {
    const bytes = new Uint8Array(await (await fetch(img.src)).arrayBuffer())
    return 'data:image/jpeg;base64,' + btoa(String.fromCharCode(...bytes))
  })))
  const actualPhotos = (uploads, first) => uploads.filter(upload => upload.cities.includes('York') === first).map(upload => upload.data)
  await firstPreview.getByRole('img').first().waitFor()
  await secondPreview.getByRole('img').first().waitFor()
  const defaultFirst = await previewBytes(firstPreview)
  const defaultSecond = await previewBytes(secondPreview)
  assert.equal(defaultFirst.length, 3)
  assert.equal(defaultSecond.length, 3)
  assert.equal(await page.getByRole('button', { name: /Edit photos for Cara/ }).count(), 0)
  assert.equal(await page.getByRole('list', { name: /Photos for Template 1 for Nora/ }).count(), 0)
  assert.deepEqual(await page.evaluate(() => globalThis.photoTest.opened), [])

  await page.getByRole('button', { name: /Start automation for Mina/ }).click()
  await page.waitForFunction(() => globalThis.photoTest.uploads.length === 6)
  const defaults = await page.evaluate(() => globalThis.photoTest.uploads)
  const cityGroups = [...new Map(defaults.map(upload => [upload.cities.join(','), upload.cities])).values()]
  assert.deepEqual(cityGroups.sort((a, b) => b[3].localeCompare(a[3])), [
    ['Harrisburg', 'Lancaster', 'Reading', 'York', 'Hershey'],
    ['Harrisburg', 'Lancaster', 'Reading', 'Lebanon', 'Carlisle'],
  ])
  assert.deepEqual(actualPhotos(defaults, true), defaultFirst)
  assert.deepEqual(actualPhotos(defaults, false), defaultSecond)

  const review = page.getByRole('dialog', { name: 'Review template photos' })
  const firstSlot = review.getByRole('region', { name: 'Template 1 for Mina in Harrisburg' })
  const secondSlot = review.getByRole('region', { name: 'Template 2 for Mina in Harrisburg' })
  const edit = page.getByRole('button', { name: /Edit photos for Mina/ })
  assert.equal(await review.count(), 0)
  await edit.click()
  await review.waitFor()
  await firstSlot.getByLabel(/^Replace /).first().setInputFiles({ name: 'replacement.png', mimeType: 'image/png', buffer: Buffer.from(extraPhotos[0]) })
  await firstSlot.getByRole('img', { name: 'replacement.png' }).waitFor()
  await firstSlot.getByRole('button', { name: /^Add photos to/ }).click()
  const firstFolder = page.getByRole('dialog', { name: 'Add photos to Template 1 for Mina' })
  await firstFolder.getByRole('checkbox', { name: 'Portrait 1.png', exact: true }).check()
  await firstFolder.getByRole('button', { name: 'Add selected photos' }).click()
  await firstSlot.getByRole('img', { name: 'Portrait 1.png' }).waitFor()
  await secondSlot.getByRole('button', { name: /^Add photos to/ }).click()
  const folder = page.getByRole('dialog', { name: 'Add photos to Template 2 for Mina' })
  await folder.getByRole('heading', { name: 'Model pics / Mina' }).waitFor()
  assert.equal(await folder.getByText('Already added', { exact: true }).count(), 3)
  assert.equal(await folder.locator('[data-assigned-templates="1"]').count(), 3)
  assert.equal(await folder.locator('[data-assigned-templates="2"]').count(), 3)
  await folder.getByText('Badges show which templates already use each photo.').waitFor()
  assert.equal(await folder.getByRole('checkbox', { name: 'id-library.png' }).count(), 0)
  assert.equal(await folder.getByRole('checkbox', { name: 'Cara portrait.png' }).count(), 0)
  const browse = folder.getByLabel('Browse photos for Template 2 for Mina')
  await browse.setInputFiles({ name: 'id.png', mimeType: 'image/png', buffer: Buffer.from(extraPhotos[1]) })
  await folder.getByRole('alert').getByText(/verification image/).waitFor()
  for (let index = 1; index <= 9; index++) await folder.getByRole('checkbox', { name: `Portrait ${index}.png`, exact: true }).check()
  assert.ok(await folder.getByRole('checkbox', { name: 'Portrait 10.png', exact: true }).isDisabled())
  assert.ok(await browse.isDisabled())
  await folder.getByRole('checkbox', { name: 'Portrait 9.png', exact: true }).uncheck()
  await folder.getByRole('button', { name: 'Add selected photos' }).click()
  await secondSlot.getByRole('img', { name: 'Portrait 8.png' }).waitFor()
  assert.equal(await secondSlot.getByRole('img').count(), 11)
  await secondSlot.getByRole('button', { name: /^Add photos to/ }).click()
  await folder.getByRole('heading', { name: 'Model pics / Mina' }).waitFor()
  assert.equal(await folder.getByText('Already added', { exact: true }).count(), 11)
  assert.equal(await folder.locator('[data-assigned-templates="1 2"]').filter({ has: page.getByRole('checkbox', { name: 'Portrait 1.png', exact: true }) }).count(), 1)
  await browse.setInputFiles({ name: 'additional.png', mimeType: 'image/png', buffer: Buffer.from(extraPhotos[1]) })
  await secondSlot.getByRole('img', { name: 'additional.png' }).waitFor()
  assert.equal(await secondSlot.getByRole('img').count(), 12)
  assert.equal(await secondSlot.getByRole('button', { name: /^Add photos to/ }).count(), 0)
  await firstSlot.getByRole('button', { name: /^Add photos to/ }).click()
  await firstFolder.locator('[data-assigned-templates="1 2"]').filter({ has: page.getByRole('checkbox', { name: 'Portrait 1.png', exact: true }) }).waitFor()
  await firstFolder.getByRole('button', { name: 'Back to review' }).click()

  const first = await previewBytes(firstSlot)
  const second = await previewBytes(secondSlot)
  await review.getByRole('button', { name: 'Apply photo choices' }).click()
  await firstPreview.getByRole('img', { name: 'replacement.png' }).waitFor()
  await secondPreview.getByRole('img', { name: 'additional.png' }).waitFor()
  assert.equal(await page.evaluate(() => globalThis.photoTest.uploads.length), 6)
  await page.getByRole('button', { name: /Continue for Mina/ }).click()
  await page.waitForFunction(() => globalThis.photoTest.uploads.length === 22)
  const actual = await page.evaluate(() => ({ uploads: globalThis.photoTest.uploads, listScans: globalThis.photoTest.listScans }))
  assert.deepEqual(actual.listScans, [[true, true], [true, true]])
  assert.deepEqual(actualPhotos(actual.uploads.slice(6), true), first)
  assert.deepEqual(actualPhotos(actual.uploads.slice(6), false), second)
  assert.equal(await review.count(), 0)

  await page.getByRole('button', { name: /Start automation for Cara/ }).click()
  await page.waitForFunction(() => globalThis.photoTest.schedules.length === 8 &&
    globalThis.photoTest.openTabs().filter(tab => tab.url.endsWith('/account/all_templates')).length === 1)
  assert.equal(await page.evaluate(() => globalThis.photoTest.openTabs().find(tab => tab.url.endsWith('/account/all_templates')).id), 1000)

  await page.getByRole('button', { name: /Start automation for Nora/ }).click()
  await page.getByRole('alert').filter({ hasText: /Could not verify the posting cities for Template 1/ }).waitFor()
  assert.equal(await page.evaluate(() => globalThis.photoTest.uploads.length), 22)
  await page.evaluate(() => { globalThis.photoTest.canReadCities = true })
  await page.getByRole('button', { name: /Continue for Nora/ }).click()
  await page.waitForFunction(() => globalThis.photoTest.uploads.length === 24)
  assert.deepEqual(await page.evaluate(() => globalThis.photoTest.uploads.slice(22).map(upload => upload.cities)),
    Array.from({ length: 2 }, () => ['Albany', 'Troy', 'Schenectady', 'Halfmoon', 'Rotterdam']))
  await page.waitForFunction(async () => {
    const key = 'model-schedule-template-saves'
    const entries = (await chrome.storage.local.get(key))[key]?.entries ?? []
    const saved = entries.find(entry => entry.savedId === 25)
    const reused = entries.find(entry => entry.savedId === 22)
    const { savedTabId, openTabs } = globalThis.photoTest
    return reused?.reusedCities?.includes('Troy (NY)') && saved && saved.confirmationTabId === undefined &&
      savedTabId && !openTabs().some(tab => tab.id === savedTabId)
  })
  assert(await page.evaluate(() => globalThis.photoTest.openTabs().some(tab => tab.id === 1000)))

  await page.getByRole('button', { name: 'Set up', exact: true }).click()
  const settings = page.getByRole('region', { name: 'Model photos' })
  const rootPicker = settings.getByLabel('Choose root folder')
  await settings.getByText('Choose the folder that contains all the individual model photo folders.').waitFor()
  await settings.getByText('20 photos saved').waitFor()
  const directory = await mkdtemp(join(tmpdir(), 'extension-model-photos-'))
  try {
    const minaFolder = join(directory, 'Mina')
    const caraFolder = join(directory, 'Cara')
    await Promise.all([mkdir(minaFolder), mkdir(caraFolder)])
    await Promise.all([
      writeFile(join(minaFolder, '1.png'), Buffer.from(extraPhotos[0])),
      writeFile(join(caraFolder, '1.png'), Buffer.from(extraPhotos[1])),
    ])
    await rootPicker.setInputFiles(directory)
    await settings.getByText('2 photos saved').waitFor()
    await page.getByRole('button', { name: 'Skip the Games', exact: true }).click()
    await firstPreview.getByRole('img', { name: '1.png' }).waitFor()
    assert.equal(await firstPreview.getByRole('img').count(), 1)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
  console.log('Template photo previews and editing pass. Scheduling closes the workflow tabs, and Set up saves a shared model photo root.')
} finally {
  await context.close()
}
