import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const extension = resolve('dist')
const context = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true,
  args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension,
    '--host-resolver-rules=MAP skipthegames.com ~NOTFOUND'] })

try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
  const timezone = 'America/New_York'
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, dateStyle: 'short' }).format(new Date())
  const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10)
  const lila = { id: 1, name: 'Lila Portuguese American' }
  const chloe = { id: 2, name: 'Chloe from Catalonia' }
  const feed = { timezone, from: today, to: tomorrow, schedules: [
    { model: lila, date: today, location: 'Poughkeepsie/Fishkills' },
    { model: chloe, date: today, location: 'Harrisburg' },
    { model: chloe, date: tomorrow, location: 'Albany' },
  ] }
  await worker.evaluate(feed => {
    const fetchReal = globalThis.fetch
    const createTab = chrome.tabs.create.bind(chrome.tabs)
    globalThis.siteTabRequests = []
    chrome.tabs.create = properties => {
      if (!properties.url?.startsWith('https://skipthegames.com/')) return createTab(properties)
      globalThis.siteTabRequests.push(properties)
      // Attach Playwright before navigating a tab opened outside the dashboard.
      return createTab({ ...properties, url: 'about:blank' })
    }
    globalThis.calendarFetchCount = 0
    globalThis.fetch = (input, init) => {
      if (String(input) !== 'https://bellefemme.fun/api/v1/model-schedules') return fetchReal(input, init)
      globalThis.calendarFetchCount++
      return Promise.resolve(Response.json(feed))
    }
  }, feed)

  const path = id => '/account/create_your_post/post?template_id=' + id
  const editPath = '/account/create_your_post?template_id=42'
  const listUrl = 'https://skipthegames.com/account/all_templates'
  const editUrl = new URL(editPath, listUrl).href
  const loginUrl = 'https://skipthegames.com/auth/login'
  const pages = [listUrl, listUrl + '?page=2', listUrl + '?page=3']
  const templates = [
    [[31, 'Lila in Poughkeepsie'], [33, 'Lila in Harrisburg']],
    [[43, 'Chloe in Albany'], [42, 'Chloe in Harrisburg']],
    [[32, 'Lila in Fishkill']],
  ]
  const requests = []
  let signedIn = true
  let releasePageTwo
  const pageTwoGate = new Promise(resolve => { releasePageTwo = resolve })
  await context.route('https://skipthegames.com/**', async route => {
    const request = route.request()
    requests.push(`${request.method()} ${request.url()}`)
    if (request.method() === 'GET' && request.url() === loginUrl) {
      return route.fulfill({ contentType: 'text/html', body: '<form><input name="username"><input type="password"></form>' })
    }
    if (request.method() === 'GET' && request.url() === editUrl) {
      return route.fulfill({ contentType: 'text/html', body: `
        <ol><li>
          Where would you like to post?
          <div>Country/State/Province: <b>Pennsylvania</b><br>City:<strong>Harrisburg</strong><br>
            <a href="#">change city</a><a href="#">remove city</a></div>
          <div>Country/State/Province: <b>Pennsylvania</b><br><span>City: Mechanicsburg</span><br>
            <span><a href="#">change city</a><a href="#">remove city</a></span></div>
          <div>Country/State/Province: <b>Pennsylvania</b><br>City:<span>Carlisle</span><br>
            <a href="#">remove city</a></div>
          <div hidden>City:<strong>Hidden city</strong> <a href="#">change city</a></div>
        </li></ol>
        <form><input name="subject" value="Chloe in Harrisburg ❤️"><textarea name="body"></textarea>
          <label>Your location <input name="post_location" value="Profile location"></label><button>Save changes</button></form>
      ` })
    }
    const index = pages.indexOf(request.url())
    if (request.method() !== 'GET' || index < 0) return route.abort()
    if (index === 1) await pageTwoGate
    const body = '<table>' + templates[index].map(([id, title]) =>
      `<tr><td><a href="${path(id)}">${title}</a></td>${id === 42 ? `<td><a href="${editPath}">Edit</a></td>` : ''}</tr>`).join('') + '</table>'
    return route.fulfill({ contentType: 'text/html', body })
  })

  const page = context.pages()[0]
  const navigationErrors = []
  let tabIndex = 0
  const loadSiteTab = site => {
    const index = tabIndex++
    void worker.evaluate(index => globalThis.siteTabRequests[index].url, index)
      .then(url => site.goto(signedIn ? url : loginUrl)).catch(error => navigationErrors.push(error.message))
  }
  context.on('page', loadSiteTab)
  const pageThree = context.waitForEvent('request', { predicate: request => request.url() === pages[2], timeout: 8000 })
  try {
    await page.goto(worker.url().replace('background.js', 'index.html'))
    await pageThree
  } finally {
    releasePageTwo()
  }
  const row = name => page.getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) })
  const template = (name, number, city) => row(name).getByRole('button', { name: `Open Template ${number} for ${name} in ${city}`, exact: true })
  const lilaFirst = template(lila.name, 1, 'Poughkeepsie/Fishkills')
  const lilaSecond = template(lila.name, 2, 'Poughkeepsie/Fishkills')
  await lilaSecond.waitFor()
  assert.equal(await lilaFirst.textContent(), 'Poughkeepsie/Fishkills')
  assert.equal(await template(chloe.name, 1, 'Harrisburg').textContent(), 'Harrisburg')
  const chloeCities = row(chloe.name).locator('.schedule-template-cities')
  await chloeCities.getByText('Posting cities', { exact: true }).waitFor()
  assert.equal(await chloeCities.textContent(), 'Posting cities Harrisburg, Mechanicsburg, Carlisle')
  assert.equal(await row(lila.name).locator('.schedule-template-cities').count(), 0)
  assert.deepEqual(await row(lila.name).locator('.template-reused-badge').allTextContents(), ['R', 'R'])
  assert.equal(await row(lila.name).getByRole('button', { name: /Schedule Template/ }).count(), 0)
  assert.equal(await row(chloe.name).getByRole('button', { name: /Start automation/ }).count(), 1)
  await page.evaluate(() => {
    chrome.tabs.create = properties => { globalThis.openedTemplate = properties.url; return Promise.resolve({}) }
  })
  await lilaFirst.click()
  assert.equal(await page.evaluate(() => globalThis.openedTemplate), 'https://skipthegames.com' + path(32))
  await page.getByRole('button', { name: 'Next day' }).click()
  await template(chloe.name, 1, 'Albany').waitFor()
  assert.equal(await row(chloe.name).getByRole('button').count(), 1)
  assert.equal(await row(chloe.name).getByText('Posting cities unavailable').count(), 1)

  await page.reload()
  await lilaSecond.waitFor()
  const checkCalendar = () => page.evaluate(() => chrome.runtime.sendMessage({ channel: 'model-schedule' }))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await checkCalendar()
  assert.equal(await worker.evaluate(() => globalThis.calendarFetchCount), 1)
  const listRequests = [...pages, editUrl].map(url => `GET ${url}`)
  assert.deepEqual([...requests].sort(), [...listRequests].sort())
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('model-schedule-template-saves'))['model-schedule-template-saves']), undefined)

  signedIn = false
  const staleCalendar = () => worker.evaluate(async () => {
    const key = 'model-schedule-result'
    const { [key]: current } = await chrome.storage.local.get(key)
    await chrome.storage.local.set({ [key]: { ...current, checkedAt: Date.now() - 86400000 } })
  })
  await staleCalendar()
  await page.reload()
  const signIn = page.getByRole('link', { name: 'Sign in to Skip the Games' })
  await signIn.waitFor()
  assert.equal(await signIn.getAttribute('href'), listUrl)
  await lilaSecond.waitFor()
  assert.equal(await chloeCities.textContent(), 'Posting cities Harrisburg, Mechanicsburg, Carlisle')
  assert.equal(await page.getByText(/Last refresh .* succeeded/).count(), 1)
  assert.equal(await worker.evaluate(async url => (await chrome.tabs.query({})).some(tab => tab.url === url), loginUrl), false)

  signedIn = true
  await page.reload()
  await signIn.waitFor()
  await checkCalendar()
  assert.equal(requests.length, 5)
  await staleCalendar()
  await page.reload()
  await checkCalendar()
  await signIn.waitFor({ state: 'hidden' })
  await lilaSecond.waitFor()
  assert.deepEqual([...requests].sort(), [...listRequests, `GET ${loginUrl}`, ...listRequests].sort())
  assert.deepEqual(await worker.evaluate(() => globalThis.siteTabRequests),
    [listUrl, editUrl, listUrl, listUrl, editUrl].map(url => ({ url, active: false })))
  assert.deepEqual(navigationErrors, [])
  assert.equal(await worker.evaluate(async urls => (await chrome.tabs.query({})).some(tab => urls.includes(tab.url)), [listUrl, editUrl]), false)
  await worker.evaluate(async () => {
    const key = 'model-schedule-result'
    const { [key]: current } = await chrome.storage.local.get(key)
    current.templateCities = {}
    await chrome.storage.local.set({ [key]: current })
  })
  await checkCalendar()
  await chloeCities.getByText('Posting cities', { exact: true }).waitFor()
  assert.equal(await worker.evaluate(() => globalThis.calendarFetchCount), 3)

  context.off('page', loadSiteTab)
  const landingUrl = 'https://skipthegames.com/account'
  await context.route(landingUrl, route => route.fulfill({ contentType: 'text/html', body: '<h1>Account</h1>' }))
  const unrelatedTab = await context.newPage()
  const creationTab = await context.newPage()
  await unrelatedTab.goto(landingUrl)
  await creationTab.goto(landingUrl)
  await creationTab.bringToFront()
  await worker.evaluate(async ({ lila, today, landingUrl }) => {
    const [tab] = await chrome.tabs.query({ url: landingUrl, active: true })
    if (!tab) throw new Error('Could not find the creation tab.')
    const city = 'Poughkeepsie/Fishkills'
    await chrome.storage.local.set({ 'model-schedule-template-saves': { date: today, entries: [{
      key: JSON.stringify([today, lila.id, city, 1]), model: lila.name, city, number: 1,
      title: 'Lila in Fishkill', previousIds: [], savedId: 32, confirmationTabId: tab.id,
    }] } })
  }, { lila, today, landingUrl })
  await Promise.all([creationTab.waitForEvent('close', { timeout: 8000 }), page.reload()])
  assert.equal(unrelatedTab.isClosed(), false)
  await page.waitForFunction(async () => {
    const key = 'model-schedule-template-saves'
    const [save] = (await chrome.storage.local.get(key))[key].entries
    return save.savedId === 32 && save.confirmationTabId === undefined
  })
  console.log('Calendar refresh reads all template pages, upgrades cached posting cities, and closes a confirmed creation tab after reload.')
} finally {
  await context.close()
}
