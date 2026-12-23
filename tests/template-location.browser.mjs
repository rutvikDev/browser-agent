import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { chromium } from 'playwright'

const sourceRoot = new URL('../src/', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(sourceRoot) && /^\.\.?\//.test(specifier)) {
      return nextResolve(specifier + '.ts', context)
    }
    return nextResolve(specifier, context)
  },
})
const { modelScheduleDate } = await import('../src/assistant/modelSchedule.ts')
const { availablePostingCities, closeSavedTemplateTab, createTemplateProofread, prepareModelTemplate } = await import('../src/assistant/skipTheGames.ts')
hooks.deregister()

const browser = await chromium.launch({ channel: 'chromium' })
try {
  const page = await browser.newPage()
  const contentType = 'text/html; charset=utf-8'
  const proofread = '/account/create_your_post/proofread?cache_id=1'
  const cityChoices = { 'New York': ['Poughkeepsie', 'Carmel Hamlet', 'Newburgh', 'Beacon', 'Peekskill'], Connecticut: ['Danbury'] }
  const cities = [
    { city: 'Poughkeepsie', region: 'New York', countryCode: 'US' },
    { city: 'Carmel Hamlet', region: 'New York', countryCode: 'US' },
    { city: 'Danbury', region: 'Connecticut', countryCode: 'US' },
    { city: 'Beacon', region: 'New York', countryCode: 'US' },
    { city: 'Peekskill', region: 'New York', countryCode: 'US' },
  ]
  let submitted
  await page.route('https://skipthegames.com/**', async route => {
    if (route.request().method() === 'POST') {
      assert.equal(new URL(route.request().url()).pathname, '/account/create_your_post/proofread')
      submitted = new URLSearchParams(route.request().postData())
      return route.fulfill({ contentType, body: `
        <h1>${submitted.get('title')}</h1>
        <button>The template is good—let’s save it</button>
      ` })
    }
    return route.fulfill({ contentType, body: `
      <section id="posting-cities">
        <div>City:<strong>Poughkeepsie</strong><a href="#" onclick="openPicker(this.parentElement); return false">change city</a></div>
        <div>City:<strong>Newburgh</strong><a href="#" onclick="this.parentElement.remove(); return false">remove city</a></div>
        <a href="#" onclick="const row = document.createElement('div'); this.before(row); openPicker(row); return false">add city</a>
      </section>
      <script>
        function openPicker(row) {
          const choices = ${JSON.stringify(cityChoices)}
          const regions = Object.keys(choices).map(name => '<option>' + name + '</option>').join('')
          row.innerHTML = '<select><option value="">Choose state</option>' + regions + '</select><select hidden></select>'
          const [state, city] = row.querySelectorAll('select')
          state.onchange = () => {
            city.hidden = false
            city.innerHTML = '<option value="">Choose city</option>' + choices[state.value].map(name => '<option>' + name + '</option>').join('')
          }
          city.onchange = () => {
            const name = city.value
            row.innerHTML = 'City:<strong></strong><a href="#">change city</a> <a href="#">remove city</a>'
            row.querySelector('strong').textContent = name
            const [change, remove] = row.querySelectorAll('a')
            change.onclick = event => { event.preventDefault(); openPicker(row) }
            remove.onclick = event => { event.preventDefault(); row.remove() }
            if (document.querySelectorAll('#posting-cities strong').length === 5) {
              document.querySelector('#posting-cities > a').hidden = true
            }
          }
        }
      </script>
      <form action="${proofread}" method="post">
        <input name="title" placeholder="Make it descriptive" required>
        <div><div><span>Your location</span><small>Required</small></div>
          <div><input name="post_location" value="Albany" required></div></div>
        <textarea name="body"></textarea>
        <button>Create template</button>
      </form>
    ` })
  })

  globalThis.chrome = {
    tabs: {
      create: async ({ url }) => {
        await page.goto(url)
        return { id: 1 }
      },
      get: async () => ({ url: page.url(), status: 'complete' }),
      update: async () => {},
      remove: async () => {},
    },
    scripting: {
      executeScript: async ({ func, args = [] }) => [{ result: await page.evaluate(
        ({ script, args }) => (0, eval)(`(${script})`)(...args), { script: func.toString(), args },
      ) }],
    },
  }

  const unavailable = { city: 'Kingston', region: 'New York', countryCode: 'US' }
  assert.deepEqual(await availablePostingCities([unavailable, ...cities]), { cities, unavailable: [unavailable] })

  const timezone = 'America/New_York'
  const result = await prepareModelTemplate({
    tabId: 2, name: 'Kate', referenceBody: '$125 for 45 minutes.', bodyKey: 'body',
    draft: { title: 'Kate in Albany', fields: [] },
  }, { date: modelScheduleDate(timezone), timezone, titleIndex: 3, titleCity: 'Poughkeepsie/Fishkills' }, {
    cities,
  }, { read: () => [], reserve: () => {} })

  const title = '🥵🥵Smoking Hot Kate in Poughkeepsie !!🥵🥵'
  assert.equal(await page.locator('[name=title]').inputValue(), title)
  const location = page.locator('[name=post_location]')
  assert.equal(await location.inputValue(), 'Poughkeepsie')
  assert.deepEqual(await page.locator('#posting-cities strong').allTextContents(), cities.map(place => place.city))

  const postingCities = result.cities.filter(place => place.added).map(place => place.city)
  await assert.rejects(() => createTemplateProofread(result.tabId, result.copy.title, result.copy.titleCity, [postingCities[0], postingCities[0]]),
    /exactly 5 distinct posting cities/)
  await page.locator('#posting-cities').evaluate(el => el.insertAdjacentHTML('afterbegin', '<div id="extra-city">City:<strong>Newburgh</strong><a href="#">remove city</a></div>'))
  await assert.rejects(() => createTemplateProofread(result.tabId, result.copy.title, result.copy.titleCity, postingCities), /outside the verified selection/)
  await page.locator('#extra-city').evaluate(el => el.remove())
  const openProofread = () => createTemplateProofread(result.tabId, result.copy.title, result.copy.titleCity, postingCities)
  await location.fill('Fishkill')
  await assert.rejects(openProofread, /“Your location” field must match the title city \(Poughkeepsie\)/)
  assert.equal(submitted, undefined)
  await location.fill('Poughkeepsie')
  await openProofread()
  assert.equal(submitted.get('title'), title)
  assert.equal(submitted.get('post_location'), 'Poughkeepsie')

  const openTabs = new Map([
    [1, { url: 'https://skipthegames.com/account/create_your_post/post?cache_id=1' }],
    [2, { url: 'https://skipthegames.com/account/create_your_post/post?cache_id=2' }],
    [3, { url: 'https://skipthegames.com/account/create_your_post/post?template_id=42', pinned: true }],
    [4, { url: 'https://skipthegames.com/account/create_your_post/post?template_id=43' }],
    [5, { url: 'https://example.com/account/another-page' }],
    [6, { url: 'https://skipthegames.com/account/create_your_post/post?template_id=42', status: 'loading' }],
  ])
  chrome.tabs.get = async id => openTabs.get(id)
  chrome.tabs.remove = async id => { openTabs.delete(id) }
  assert.equal(await closeSavedTemplateTab(1, 42, { proofreadCacheId: '1' }), true)
  assert.equal(await closeSavedTemplateTab(2, 42, { proofreadCacheId: '1' }), false)
  for (const tabId of [3, 4, 5]) assert.equal(await closeSavedTemplateTab(tabId, 42, { proofreadCacheId: '1', justCreated: true }), false)
  assert.equal(await closeSavedTemplateTab(6, 42), true)
  assert.deepEqual([...openTabs.keys()], [2, 3, 4, 5])
} finally {
  await browser.close()
}
