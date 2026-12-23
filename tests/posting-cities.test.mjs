import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const moduleUrl = new URL('../src/assistant/postingCities.ts', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === moduleUrl && ['./ollama', './postingCityCatalog'].includes(specifier)) {
      return nextResolve(specifier + '.ts', context)
    }
    return nextResolve(specifier, context)
  },
})
const { maxCitiesPerTemplate, planTemplateCityGroups, planTemplatePostingCities, postingCityKey } = await import(moduleUrl)
const { parsePostingCityCatalog } = await import('../src/assistant/postingCityCatalog.ts')
hooks.deregister()

globalThis.chrome = {
  declarativeNetRequest: { updateSessionRules: async () => {} },
  runtime: { id: 'posting-cities-test', getPlatformInfo: async () => ({}) },
}

const timezone = 'America/New_York'
const place = (city, region = 'New York') => ({ city, region, countryCode: 'US' })
const allAvailable = async cities => ({ cities, unavailable: [] })

async function bundledCatalog() {
  const files = ['cities-by-location-template', 'skipthegames-cities', 'skipthegames-city-coordinates']
  return parsePostingCityCatalog(...await Promise.all(
    files.map(file => readFile(new URL('../JSON/' + file + '.json', import.meta.url), 'utf8')),
  ))
}

function makeCatalog(mappings, places, pointTimezone = timezone) {
  const groups = {}
  const regions = {}
  for (const [index, { city, region, countryCode }] of places.entries()) {
    const key = region.toLowerCase()
    const cities = groups[key] ??= []
    cities.push(city)
    regions[key] ??= { name: region, countryCode, cities: {} }
    const coordinates = [41.7, -73.92 + index / 1000]
    regions[key].cities[city] = pointTimezone ? [...coordinates, pointTimezone] : coordinates
  }
  return parsePostingCityCatalog(JSON.stringify(mappings), JSON.stringify(groups), JSON.stringify({ regions }))
}

function stateRequest(options) {
  const request = JSON.parse(options.body)
  assert.equal(request.think, false)
  assert.equal(request.stream, false)
  assert.equal(request.options.num_predict, 24)
  assert.deepEqual(request.format.required, ['state'])
  const data = JSON.parse(request.messages[1].content.split('\n\nFollow the system instructions')[0])
  assert.deepEqual(request.format.properties.state.enum, [...data.states, null])
  assert.deepEqual(Object.keys(data), ['scheduledLocation', 'timezone', 'states'])
  return data
}

function stateResponse(state) {
  return Response.json({ message: { content: JSON.stringify({ state }) } })
}

function routeResponse(url, seconds = 1200, meters = 20000) {
  assert(url.pathname.startsWith('/table/v1/driving/'))
  const count = url.searchParams.get('destinations').split(';').length
  const values = n => Array.isArray(n) ? n : Array(count).fill(n)
  return Response.json({ code: 'Ok', durations: [values(seconds)], distances: [values(meters)] })
}

test('uses the bundled JSON order for the Poughkeepsie/Fishkills calendar alias', async t => {
  const catalog = await bundledCatalog()
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request') })
  const limit = 2 * maxCitiesPerTemplate - 1
  const { cities } = await planTemplatePostingCities('Poughkeepsie/Fishkills (NY)', timezone, catalog, [], limit, allAvailable,
    { minimum: 2, primaryMode: 'required' })
  const expected = catalog.byLocation.get('poughkeepsie').map(place => place.city).filter(city => city !== 'Poughkeepsie')
  assert.deepEqual(cities.map(place => place.city), ['Poughkeepsie', ...expected].slice(0, limit))
  assert.equal(new Set(cities.map(place => postingCityKey(place.city))).size, cities.length)
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(postingCityKey('Tysons Corner (Virginia)'), postingCityKey('Tyson Corners'))
})

test('named calendar mappings supply the verified mapped cities up to the split limit', async t => {
  const catalog = await bundledCatalog()
  const catalogPairs = new Set(catalog.places.map(({ city, region }) => JSON.stringify([city, region])))
  assert(catalog.places.some(({ city, region }) => city === 'Kansas City, Kansas' && region === 'Kansas'))
  assert(catalog.places.some(({ city, region }) => city === 'Seoul' && region === 'Korea, Republic of'))
  assert(catalog.places.find(place => place.city === 'Worcester' && place.region === 'Massachusetts')?.coordinates)
  const limit = 2 * maxCitiesPerTemplate - 1
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request') })

  for (const [location, mapped] of catalog.byLocation) {
    if (location === 'other') continue
    assert(mapped.every(({ city, region }) => catalogPairs.has(JSON.stringify([city, region]))), location)
    assert.equal(new Set(mapped.map(place => postingCityKey(place.city))).size, mapped.length, location)
    const unavailable = mapped.slice(1, 2)
    const excluded = mapped.slice(2, 3).map(place => place.city)
    const { cities } = await planTemplatePostingCities(location, timezone, catalog, excluded, limit, async cities => ({
      cities: cities.filter(place => !unavailable.includes(place)),
      unavailable,
    }), { minimum: 1 })
    assert.equal(cities.length, Math.min(limit, mapped.length - unavailable.length - excluded.length), location)
    assert(cities.every(place => !unavailable.includes(place) && !excluded.includes(place.city)), location)
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('does not substitute a nearby city for a required primary location', async t => {
  const primary = place('Albany')
  const nearby = [place('Latham'), place('Troy')]
  const catalog = makeCatalog({ albany: { cities: [primary, ...nearby] } }, [primary, ...nearby])
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request') })
  await assert.rejects(planTemplatePostingCities('Albany', timezone, catalog, [], maxCitiesPerTemplate, async cities => ({
    cities: cities.filter(city => city.city !== 'Albany'), unavailable: [primary],
  }), { minimum: 2, primaryMode: 'required' }), /Could not verify Albany as the primary posting city/)
  assert.equal(fetch.mock.callCount(), 0)
})

test('orders the verified nearby cities by popularity and repeats only the top two', async t => {
  const cities = ['Albany', 'Troy', 'Schenectady', 'Guilderland', 'Halfmoon', 'Clifton Park', 'Rotterdam', 'Saratoga']
    .map((city, index) => ({ ...place(city), popularityRank: index + 1 }))
  const catalog = makeCatalog({ albany: { cities: [...cities].reverse() } }, cities)
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request') })
  const plan = await planTemplateCityGroups('Albany', timezone, catalog, [], async candidates => ({
    cities: candidates.filter(city => city.city !== 'Schenectady'),
    unavailable: candidates.filter(city => city.city === 'Schenectady'),
  }))
  assert.deepEqual(plan.groups.map(group => group.map(city => city.city)), [
    ['Albany', 'Troy', 'Guilderland', 'Halfmoon', 'Rotterdam'],
    ['Albany', 'Troy', 'Guilderland', 'Clifton Park', 'Saratoga'],
  ])
  assert.deepEqual(plan.unavailable.map(city => city.city), ['Schenectady'])
  assert.equal(fetch.mock.callCount(), 0)
})

test('uses Westchester, New York first for both Tarrytown templates', async t => {
  const catalog = await bundledCatalog()
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request') })
  const checked = []
  const plan = await planTemplateCityGroups('Tarrytown (NY)', timezone, catalog, ['Westchester'], async cities => {
    checked.push(cities[0])
    return allAvailable(cities)
  })
  assert.deepEqual(checked.map(({ city, region }) => [city, region]), [['Westchester', 'New York']])
  assert.deepEqual(plan.groups.map(group => group.map(({ city }) => city)), [
    ['Westchester', 'Bronx', 'Manhattan', 'Yonkers', 'White Plains'],
    ['Westchester', 'Bronx', 'Manhattan', 'Stamford', 'Greenwich'],
  ])
  const withoutWestchester = async cities => ({
    cities: cities.filter(place => place.city !== 'Westchester'),
    unavailable: cities.filter(place => place.city === 'Westchester'),
  })
  const fallback = await planTemplateCityGroups('Tarrytown', timezone, catalog, [], withoutWestchester)
  assert.deepEqual(fallback.groups.map(group => group.map(({ city }) => city)), [
    ['Bronx', 'Mt Vernon', 'Manhattan', 'Yonkers', 'White Plains'],
    ['Bronx', 'Mt Vernon', 'Manhattan', 'Stamford', 'Greenwich'],
  ])
  const missing = await planTemplateCityGroups('Tarrytown', timezone, catalog, [], withoutWestchester, {
    number: 1, cities: ['Westchester', 'Bronx', 'Yonkers', 'White Plains', 'Mt Vernon'],
  })
  assert.deepEqual(missing.groups[1].map(({ city }) => city), ['Bronx', 'New Rochelle', 'Manhattan', 'Stamford', 'Greenwich'])
  assert.equal(fetch.mock.callCount(), 0)
})

test('promotes the highest-ranked available city when the scheduled city is missing from the picker', async t => {
  const catalog = await bundledCatalog()
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request') })
  const plan = await planTemplateCityGroups('Albany', timezone, catalog, [], async cities => ({
    cities: cities.filter(place => !['Albany', 'Troy'].includes(place.city)),
    unavailable: cities.filter(place => ['Albany', 'Troy'].includes(place.city)),
  }))
  assert.deepEqual(plan.groups.map(group => group.map(({ city }) => city)), [
    ['Schenectady', 'Pittsfield', 'Guilderland', 'Halfmoon', 'Rotterdam'],
    ['Schenectady', 'Pittsfield', 'Guilderland', 'Clifton Park', 'Saratoga'],
  ])
  assert.equal(fetch.mock.callCount(), 0)
})

test('uses lower ranks when a saved template already uses the proposed exclusive cities', async t => {
  const catalog = await bundledCatalog()
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request') })
  const existing = { number: 1, cities: ['Harrisburg', 'York', 'Hershey', 'Lebanon', 'Carlisle'] }
  const { groups } = await planTemplateCityGroups('Harrisburg', timezone, catalog, [], allAvailable, existing)
  assert.deepEqual(groups.map(group => group.map(city => city.city)), [
    [], ['Harrisburg', 'Lancaster', 'Reading', 'Hanover', 'Ephrata'],
  ])
  assert.equal(fetch.mock.callCount(), 0)
})

test('requires enough verified cities for both five-city templates', async t => {
  const cities = ['Albany', 'Troy', 'Schenectady', 'Guilderland', 'Halfmoon'].map(city => place(city))
  const catalog = makeCatalog({ albany: { cities } }, cities)
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request') })
  await assert.rejects(planTemplateCityGroups('Albany', timezone, catalog, [], allAvailable), /Confirmed 5 of 7 posting cities/)
  assert.equal(fetch.mock.callCount(), 0)
})

test('checks the 100 km road limit for additional catalog cities, including drives over an hour', async t => {
  const primary = place('Poughkeepsie')
  const curated = place('Carmel Hamlet')
  const catalog = makeCatalog({
    poughkeepsie: { cities: [primary, curated] }, albany: { cities: [place('Albany')] },
  }, [primary, curated, place('Beacon'), place('Newburgh'), place('Rhinebeck'), place('Kingston'),
    place('Fairfield', 'Connecticut'), place('Albany'), place('Dover Plains')])
  const checked = []
  const fetch = t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    assert.equal(url.searchParams.get('destinations'), '1;2;3;4')
    return routeResponse(url, [2400, 1800, 4200, 3500], [41000, 30000, 100000, 100001])
  })
  const result = await planTemplatePostingCities('Poughkeepsie (NY)', timezone, catalog, ['Dover Plains'], 4, async cities => {
    checked.push(cities.map(place => place.city))
    return { cities: cities.filter(place => place.city !== 'Beacon'), unavailable: cities.filter(place => place.city === 'Beacon') }
  })
  assert.deepEqual(checked, [['Poughkeepsie', 'Carmel Hamlet'], ['Newburgh', 'Beacon', 'Rhinebeck']])
  assert.deepEqual(result.cities.map(place => place.city), ['Poughkeepsie', 'Carmel Hamlet', 'Newburgh', 'Rhinebeck'])
  assert.equal(result.cities.at(-1).drive.maxMinutes, 70)
  assert.equal(fetch.mock.callCount(), 1)
})

test('asks once for the state of an unmapped city and then uses the nearest listed cities', async t => {
  const ma = name => place(name, 'Massachusetts')
  const il = name => place(name, 'Illinois')
  const catalog = makeCatalog({}, [ma('Springfield'), ma('Chicopee'), ma('Holyoke'), ma('Westfield'),
    il('Springfield'), il('Chatham'), il('Sherman')])
  const calls = []
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    if (url.pathname === '/api/chat') {
      calls.push('state')
      const data = stateRequest(options)
      assert.equal(data.scheduledLocation, 'Springfield')
      assert.deepEqual(data.states, ['Massachusetts', 'Illinois'])
      return stateResponse('Massachusetts')
    }
    calls.push('road')
    assert.equal(url.searchParams.get('destinations'), calls.length === 2 ? '1;2;3' : '1;2')
    return routeResponse(url)
  })
  const { cities } = await planTemplatePostingCities('Springfield', timezone, catalog, [], 3, allAvailable)
  assert.deepEqual(cities.map(place => place.city), ['Springfield', 'Chicopee', 'Holyoke'])
  assert(cities.every(place => place.region === 'Massachusetts'))
  await planTemplatePostingCities('Springfield', timezone, catalog, ['Holyoke'], 3, allAvailable)
  assert.deepEqual(calls, ['state', 'road', 'road'])
})

test('uses a uniquely indexed state without repeating a timed-out Ollama request', async t => {
  const catalog = makeCatalog({}, [place('Wingdale'), place('Wassaic')])
  const calls = []
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    if (url.pathname === '/api/chat') {
      calls.push('state')
      assert.deepEqual(stateRequest(options).states, ['New York'])
      throw new DOMException('Request timed out', 'TimeoutError')
    }
    calls.push('road')
    return routeResponse(url)
  })
  const result = await planTemplatePostingCities('Wingdale', timezone, catalog, [], 2, allAvailable)
  assert.deepEqual(result.cities.map(place => place.city), ['Wingdale', 'Wassaic'])
  assert.deepEqual(calls, ['state', 'road'])
})

test('rejects an unlisted state for an ambiguous city without searching another state', async t => {
  const catalog = makeCatalog({}, [place('Springfield', 'Massachusetts'), place('Springfield', 'Illinois')])
  const fetch = t.mock.method(globalThis, 'fetch', async (input, options) => {
    assert.equal(new URL(input).pathname, '/api/chat')
    stateRequest(options)
    return stateResponse('Alaska')
  })
  await assert.rejects(planTemplatePostingCities('Springfield', timezone, catalog, [], 5, allAvailable),
    /Could not confirm which state contains Springfield/)
  assert.equal(fetch.mock.callCount(), 1)
})

test('uses the verified timezone when Ollama is unavailable and two states list the city', async t => {
  const ma = name => place(name, 'Massachusetts')
  const catalog = makeCatalog({}, [ma('Springfield'), ma('Holyoke'), place('Springfield', 'Illinois')], null)
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    if (url.pathname === '/api/chat') throw new DOMException('Request timed out', 'TimeoutError')
    if (url.pathname === '/v1/search') {
      const common = { name: 'Springfield', feature_code: 'PPL', country_code: 'US' }
      return Response.json({ results: [
        { ...common, admin1: 'Illinois', timezone: 'America/Chicago', latitude: 39.8, longitude: -89.6 },
        { ...common, admin1: 'Massachusetts', timezone, latitude: 42.1, longitude: -72.6 },
      ] })
    }
    return routeResponse(url)
  })
  const { cities } = await planTemplatePostingCities('Springfield', timezone, catalog, [], 2, allAvailable)
  assert.deepEqual(cities.map(place => place.city), ['Springfield', 'Holyoke'])
  assert(cities.every(place => place.region === 'Massachusetts'))
})

test('geocodes the calendar city in its selected state if it is absent from the city catalog', async t => {
  const catalog = makeCatalog({}, [place('Hoboken', 'New Jersey'), place('Jersey City', 'New Jersey'), place('Brooklyn')])
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    if (url.pathname === '/api/chat') {
      assert.deepEqual(stateRequest(options).states, ['New Jersey'])
      return stateResponse('New Jersey')
    }
    if (url.pathname === '/v1/search') {
      assert.equal(url.searchParams.get('name'), 'Jersey City Heights, New Jersey')
      return Response.json({ results: [{ name: 'Jersey City Heights', admin1: 'New Jersey', country_code: 'US',
        feature_code: 'PPLX', timezone, latitude: 41.7, longitude: -73.92 }] })
    }
    return routeResponse(url)
  })
  const { cities } = await planTemplatePostingCities('Jersey City Heights, NJ', timezone, catalog, [], 2, allAvailable)
  assert.deepEqual(cities.map(place => place.city), ['Hoboken', 'Jersey City'])
  const withPrimary = await planTemplatePostingCities('Jersey City Heights, NJ', timezone, catalog, [], 3, allAvailable,
    { minimum: 2, primaryMode: 'required' })
  assert.deepEqual(withPrimary.cities.map(place => place.city), ['Jersey City Heights', 'Hoboken', 'Jersey City'])
})

test('does not repeat or borrow cities from another state when there are too few within the limit', async t => {
  const catalog = makeCatalog({}, [place('Dover Plains'), place('Wingdale'), place('Wassaic'), place('Kent', 'Connecticut')])
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    if (url.pathname === '/api/chat') {
      assert.deepEqual(stateRequest(options).states, ['New York'])
      return stateResponse('New York')
    }
    assert.equal(url.searchParams.get('destinations'), '1;2')
    return routeResponse(url, [1500, 4000], [20000, 100001])
  })
  await assert.rejects(planTemplatePostingCities('Dover Plains', timezone, catalog, [], 5, allAvailable),
    /Confirmed 2 of 5 posting cities for Dover Plains/)
})

test('applies the shared top two and alternate split to Ollama-ranked catalog cities within the road radius', async t => {
  const [primary, ...nearby] = ['Albany', 'Latham', 'Troy', 'Schenectady', 'Guilderland', 'Cohoes', 'Watervliet', 'Delmar', 'Gloversville']
    .map(city => place(city))
  const catalog = makeCatalog({ troy: { cities: [nearby[1]] } }, [primary, ...nearby])
  const order = ['Gloversville', 'Schenectady', 'Troy', 'Cohoes', 'Watervliet', 'Latham', 'Guilderland']
  let invalidRanking = false
  const mock = t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    if (url.pathname !== '/api/chat') {
      assert.equal(url.searchParams.get('destinations'), '1;2;3;4;5;6;7;8')
      return routeResponse(url, [1200, 1400, 1800, 1600, 1000, 1300, 3600, 4200],
        [18000, 21000, 40000, 25000, 16000, 19000, 100001, 100000])
    }
    const request = JSON.parse(options.body)
    if (request.format.required[0] === 'state') return stateResponse('New York')
    const data = JSON.parse(request.messages[1].content.split('\n\nFollow the system instructions')[0])
    assert.equal(data.maxRoadDistanceKm, 100)
    assert.deepEqual(data.candidates.map(city => city.city).sort(), [...order].sort())
    assert.equal(data.candidates.find(city => city.city === 'Gloversville').driveMinutes, 70)
    assert.deepEqual(request.format.properties.rankedIds.items.enum, data.candidates.map(city => city.id))
    const rankedIds = order.map(name => data.candidates.find(city => city.city === name).id)
    if (invalidRanking) rankedIds[0] = 999
    return Response.json({ message: { content: JSON.stringify({ rankedIds }) } })
  })
  const check = async candidates => ({
    cities: candidates.filter(city => city.city !== 'Gloversville'),
    unavailable: candidates.filter(city => city.city === 'Gloversville'),
  })
  const result = await planTemplateCityGroups('Albany', timezone, catalog, [], check)
  assert.deepEqual(result.groups.map(group => group.map(city => city.city)), [
    ['Albany', 'Schenectady', 'Troy', 'Cohoes', 'Latham'],
    ['Albany', 'Schenectady', 'Troy', 'Watervliet', 'Guilderland'],
  ])
  assert.deepEqual(result.unavailable.map(city => city.city), ['Gloversville'])
  assert.equal(mock.mock.callCount(), 3)
  const withoutScheduled = await planTemplateCityGroups('Albany', timezone, catalog, [], async candidates => ({
    cities: candidates.filter(city => city.city !== 'Albany'),
    unavailable: candidates.filter(city => city.city === 'Albany'),
  }))
  assert.deepEqual(withoutScheduled.groups.map(group => group.map(({ city }) => city)), [
    ['Gloversville', 'Guilderland', 'Schenectady', 'Troy', 'Watervliet'],
    ['Gloversville', 'Guilderland', 'Schenectady', 'Cohoes', 'Latham'],
  ])
  invalidRanking = true
  await assert.rejects(planTemplateCityGroups('Albany', timezone, catalog, [], check), /Expected a complete ranking of the supplied catalog city IDs/)
})
