import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const extension = resolve('dist')
const context = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true,
  args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension,
    '--host-resolver-rules=MAP utopiaguide.pl ~NOTFOUND, MAP bellefemme.fun ~NOTFOUND'] })

try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
  const timezone = 'America/New_York'
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, dateStyle: 'short' }).format(new Date())
  const monday = new Date(today + 'T00:00:00Z')
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7)
  const dateAt = offset => new Date(monday.getTime() + offset * 86400000).toISOString().slice(0, 10)
  const mina = { id: 1, name: 'Mina' }
  const nora = { id: 2, name: 'Nora' }
  const feed = { timezone, from: dateAt(0), to: dateAt(7), schedules: [
    { model: mina, date: dateAt(0), location: 'Poughkeepsie/Fishkills' },
    { model: nora, date: dateAt(0), location: 'Harrisburg' },
    { model: mina, date: dateAt(1), location: 'Albany' },
    { model: { id: 3, name: 'Next Week Model' }, date: dateAt(7), location: 'Albany' },
  ] }

  await worker.evaluate(async () => {
    const albums = [
      ['Mina', '01.jpg', 'anika-rao-full-length.jpg'],
      ['Mina', 'alternate.jpg', 'meera-sen-full-length.jpg'],
      ['Nora', '01.jpg', 'kavya-menon-full-length.jpg'],
    ]
    const photos = await Promise.all(albums.map(async ([model, name, asset]) => {
      const response = await fetch(chrome.runtime.getURL('casting/' + asset))
      const file = new File([await response.blob()], name, { type: 'image/jpeg' })
      return { file, path: `Model pics/${model}/${name}` }
    }))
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
    try {
      await new Promise((resolve, reject) => {
        const transaction = database.transaction('modelPhotos', 'readwrite')
        transaction.objectStore('modelPhotos').put({ name: 'Model pics', photos }, ['folder'])
        transaction.oncomplete = resolve
        transaction.onabort = () => reject(transaction.error)
      })
    } finally {
      database.close()
    }
  })

  await context.addInitScript(feed => {
    if (location.protocol !== 'chrome-extension:') return
    const realFetch = globalThis.fetch.bind(globalThis)
    globalThis.fetch = (input, init) => String(input) === 'https://bellefemme.fun/api/v1/model-schedules'
      ? Promise.resolve(Response.json(feed)) : realFetch(input, init)
    const tabs = new Map()
    let nextId = 0
    globalThis.utopiaDrafts = []
    chrome.permissions.request = async () => true
    chrome.permissions.contains = async () => true
    chrome.tabs.create = async ({ url }) => {
      const tab = { id: ++nextId, url, status: 'complete', windowId: 1 }
      tabs.set(tab.id, tab)
      return tab
    }
    chrome.tabs.get = async id => tabs.get(id)
    chrome.scripting.executeScript = async ({ args = [] }) => {
      if (!args.length) return [{ result: { heading: 'Threads with your posts', rows: [
        { id: '7', title: 'Belle Femme', latest: 'https://utopiaguide.pl/forums/index.php?threads/belle-femme.7/latest', timestamp: Date.now() },
      ] } }]
      globalThis.utopiaDrafts.push(args[3])
      globalThis.utopiaDraftMarkup = args[0]
      return [{ result: 'drafted' }]
    }
  }, feed)

  const url = worker.url().replace('background.js', 'index.html')
  const page = context.pages()[0]
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(url + '#utopia-guide')
  const photos = page.getByRole('list', { name: 'Utopia Guide model photos' })
  const minaRow = photos.getByRole('listitem').filter({ hasText: mina.name })
  const noraRow = photos.getByRole('listitem').filter({ hasText: nora.name })
  const automaticPhoto = minaRow.getByRole('img')
  await automaticPhoto.waitFor()
  await noraRow.getByRole('img', { name: '01.jpg' }).waitFor()
  assert.equal(await minaRow.count(), 1)
  assert.equal((await minaRow.boundingBox()).y, (await noraRow.boundingBox()).y)
  const schedule = page.getByRole('table', { name: 'This week’s scheduled models' })
  const days = schedule.getByRole('row').filter({ has: page.getByRole('rowheader') })
  assert.equal(await days.count(), 7)
  assert.equal(await days.nth(0).getByRole('cell').innerText(), 'Mina, Nora')
  assert.equal(await days.nth(1).getByRole('cell').innerText(), 'Mina')
  assert.equal(await days.nth(6).getByRole('cell').innerText(), 'No models scheduled')
  assert.equal(await page.getByText('Next Week Model', { exact: true }).count(), 0)
  assert.equal(await page.evaluate(() => globalThis.utopiaDrafts.length), 0)

  await page.setViewportSize({ width: 420, height: 900 })
  assert.ok((await noraRow.boundingBox()).y > (await minaRow.boundingBox()).y)
  assert.ok(await photos.evaluate(list => list.scrollWidth === list.clientWidth))
  await page.setViewportSize({ width: 1440, height: 900 })

  const originalPreview = await automaticPhoto.getAttribute('src')
  await page.getByRole('button', { name: 'Skip the Games', exact: true }).click()
  await schedule.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Utopia Guide', exact: true }).click()
  await schedule.waitFor()
  assert.equal(await automaticPhoto.getAttribute('src'), originalPreview)
  await page.getByRole('button', { name: 'Refresh models' }).click()
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent.includes('Refresh models') && !button.disabled))
  assert.equal(await automaticPhoto.getAttribute('src'), originalPreview)

  await minaRow.getByRole('button', { name: 'Change photo for Mina' }).click()
  const chooser = page.getByRole('dialog', { name: 'Choose one photo for Mina' })
  const selectedName = await automaticPhoto.getAttribute('alt') === '01.jpg' ? 'alternate.jpg' : '01.jpg'
  await chooser.getByRole('button', { name: 'Use ' + selectedName, exact: true }).click()
  await minaRow.getByRole('img', { name: selectedName }).waitFor()
  assert.equal(await minaRow.getByRole('img').count(), 1)
  await page.reload()
  await minaRow.getByRole('img', { name: selectedName }).waitFor()

  const previewBytes = row => row.getByRole('img').evaluate(async image => {
    await image.decode()
    const blob = await (await fetch(image.src)).blob()
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(blob)
    })
  })
  await noraRow.getByRole('img', { name: '01.jpg' }).waitFor()
  const expected = [{ name: 'Mina', data: await previewBytes(minaRow) }, { name: 'Nora', data: await previewBytes(noraRow) }]
  await page.getByRole('button', { name: 'Draft Post', exact: true }).click()
  await page.waitForFunction(() => globalThis.utopiaDrafts.length === 1)
  assert.deepEqual(await page.evaluate(() => globalThis.utopiaDrafts[0]), expected)
  const draftMarkup = await page.evaluate(() => globalThis.utopiaDraftMarkup)
  assert.match(draftMarkup, /<p>Mina<br>Nora<\/p>/)
  assert.doesNotMatch(draftMarkup, /Poughkeepsie|Harrisburg|Albany|Next Week Model/)
  await page.getByRole('button', { name: 'Draft Post', exact: true }).waitFor()

  await worker.evaluate(() => chrome.storage.session.set({ 'utopia-draft-run': { id: 'photo-test', months: 1 } }))
  const scheduled = await context.newPage()
  await scheduled.goto(url + '?utopiaRun=photo-test#utopia-guide')
  await scheduled.waitForFunction(() => globalThis.utopiaDrafts.length === 1)
  assert.deepEqual(await scheduled.evaluate(() => globalThis.utopiaDrafts[0]), expected)
  console.log('Utopia Guide groups the week by date, keeps photos through tab switches and schedule refreshes, and uses saved choices in drafts.')
} finally {
  await context.close()
}
