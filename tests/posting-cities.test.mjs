import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const moduleUrl = new URL('../src/assistant/postingCities.ts', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(context.parentURL === moduleUrl && specifier === './ollama' ? './ollama.ts' : specifier, context)
  },
})
const { resolvePickerPostingCities, resolvePostingCities, splitPostingCities } = await import(moduleUrl)
hooks.deregister()

globalThis.chrome = {
  declarativeNetRequest: { updateSessionRules: async () => {} },
  runtime: { id: 'posting-cities-test', getPlatformInfo: async () => ({}) },
}

const place = city => ({ city, region: 'Pennsylvania', countryCode: 'US' })

test('prefers closer road routes and enforces a one-hour cutoff', async t => {
  const candidates = ['Reading', 'Carlisle', 'Hershey', 'Camp Hill', 'Mechanicsburg', 'Middletown', 'Far by distance', 'No route']
  const hosts = []
  let suggestions = 0
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    hosts.push(url.hostname)
    if (url.pathname === '/api/chat') {
      const request = JSON.parse(options.body)
      const data = JSON.parse(request.messages[1].content.split('\n\nFollow the system instructions')[0])
      assert.equal(data.scheduledLocation, 'Harrisburg')
      assert.equal(data.maxDriveMinutes, 60)
      assert.equal(data.preferredDistanceKm, 40)
      const proposed = ++suggestions === 1 ? { ...place('Harrisburg'), region: 'Delaware' } : place('Harrisburg')
      if (suggestions === 2) assert.deepEqual(data.verifiedPrimary, proposed)
      return Response.json({ message: { content: JSON.stringify({
        primary: proposed, nearby: [...candidates, 'Camp Hill'].map(place),
      }) } })
    }
    if (url.pathname === '/v1/search') {
      const city = url.searchParams.get('name').split(',')[0]
      const index = candidates.indexOf(city)
      return Response.json({ results: [{ name: city, admin1: 'Pennsylvania', country_code: 'US', feature_code: 'PPL',
        latitude: 40.2, longitude: -76.88 + (index + 1) / 100 }] })
    }
    assert.equal(url.searchParams.get('sources'), '0')
    assert.equal(url.searchParams.get('destinations'), '1;2;3;4;5;6;7;8')
    return Response.json({ code: 'Ok', durations: [[3601, 2400, 1500, 478, 1100, 1350, 3600, null]],
      distances: [[99000, 40000, 23000, 6100, 13900, 22000, 74000, null]] })
  })

  const { cities } = await resolvePostingCities('Harrisburg', 'America/New_York')
  const split = splitPostingCities(cities)
  assert.deepEqual(split.first.map(city => city.city), ['Harrisburg', 'Camp Hill', 'Mechanicsburg'])
  assert.deepEqual(split.second.map(city => city.city), ['Middletown', 'Hershey', 'Carlisle'])
  assert.equal(cities.find(city => city.city === 'Carlisle').drive.distanceKm, 40)
  assert.equal(cities.find(city => city.city === 'Far by distance').drive.maxMinutes, 60)
  assert(!cities.some(city => city.city === 'Reading'))
  assert.equal(hosts.filter(host => host === 'router.project-osrm.org').length, 1)
  assert.equal(suggestions, 2)
  assert.equal(hosts.length, 12)
})

test('keeps a smaller verified list and reserves a lead city for Template 2', () => {
  const cities = ['Harrisburg', 'Camp Hill'].map(place)
  assert.deepEqual(splitPostingCities(cities), { first: [cities[0]], second: [cities[1]] })
  assert.deepEqual(splitPostingCities(cities.slice(0, 1)), { first: cities.slice(0, 1), second: [] })
})

test('uses the closest cities up to the configured cap', () => {
  const cities = ['Harrisburg', 'Camp Hill', 'Mechanicsburg', 'Middletown', 'Hershey', 'Carlisle', 'New Cumberland'].map(place)
  assert.deepEqual(splitPostingCities(cities), { first: cities.slice(0, 3), second: cities.slice(3, 6) })
})

test('uses two nearby cities on Template 1 and gives Template 2 the remaining verified cities', () => {
  const cities = ['Harrisburg', 'New Cumberland', 'Hershey', 'Carlisle', 'Example Town'].map(place)
  assert.deepEqual(splitPostingCities(cities), { first: cities.slice(0, 3), second: cities.slice(3) })
  const short = cities.slice(0, 4)
  assert.deepEqual(splitPostingCities(short), { first: cities.slice(0, 3), second: [cities[3]] })
  assert.deepEqual(splitPostingCities(short, ['Harrisburg', 'Hershey', 'Carlisle']).second, [cities[1]])
  assert.deepEqual(splitPostingCities(short, [], ['Carlisle', 'New Cumberland']).first, [cities[0], cities[2]])
})

test('fills from posting pickers across state lines through the same road checks', async t => {
  let originsLookedUp = 0
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    if (url.pathname === '/v1/search') {
      const [city, region] = url.searchParams.get('name').split(', ')
      assert.notEqual(city, 'York')
      if (city === 'Harrisburg') originsLookedUp++
      return Response.json({ results: [{ name: city, admin1: region, country_code: 'US', feature_code: 'PPL',
        latitude: 40.2, longitude: -76.83 }] })
    }
    assert.equal(url.searchParams.get('destinations'), '1;2;3')
    return Response.json({ code: 'Ok', durations: [[4788, 1320, 3500]], distances: [[99100, 22700, 69000]] })
  })
  const nearby = await resolvePickerPostingCities(place('Harrisburg'), { latitude: 40.2, longitude: -76.88 },
    [{ ...place('Harrisburg'), labels: ['Harrisburg', 'Reading', 'Hershey', 'York'] },
      { region: 'Maryland', countryCode: 'US', labels: ['Example Town'] }], ['York'])
  assert.deepEqual(nearby.map(city => [city.city, city.region]), [['Hershey', 'Pennsylvania'], ['Example Town', 'Maryland']])
  assert.equal(originsLookedUp, 0)
})

test('keeps the verified origin available when Ollama cannot supply a shortlist', async t => {
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    if (url.pathname === '/api/chat') return new Response(null, { status: 500 })
    assert.equal(url.pathname, '/v1/search')
    return Response.json({ results: [{ name: 'Harrisburg', admin1: 'Pennsylvania', country_code: 'US',
      feature_code: 'PPLA', latitude: 40.2, longitude: -76.88 }] })
  })
  const plan = await resolvePostingCities('Harrisburg', 'America/New_York')
  assert.deepEqual(plan, { cities: [place('Harrisburg')], origin: { latitude: 40.2, longitude: -76.88 } })
})

test('resolves Tyson Corners to Tysons Corner, Virginia when Open-Meteo returns no direct plural match', async t => {
  const searchedNames = []
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    if (url.pathname === '/api/chat') return new Response(null, { status: 500 })
    if (url.pathname === '/v1/search') {
      const name = url.searchParams.get('name') ?? ''
      searchedNames.push(name)
      if (name === 'Tysons Corner') {
        return Response.json({
          results: [
            {
              name: 'Tysons Corner',
              admin1: 'Virginia',
              country_code: 'US',
              feature_code: 'PPL',
              timezone: 'America/New_York',
              population: 19627,
              latitude: 38.91872,
              longitude: -77.23109,
            },
          ],
        })
      }
      return Response.json({ results: [] })
    }
    throw new Error('Unexpected fetch: ' + url.href)
  })

  const plan = await resolvePostingCities('  Tyson   Corners  ', 'America/New_York')
  assert.deepEqual(plan, {
    cities: [{ city: 'Tysons Corner', region: 'Virginia', countryCode: 'US' }],
    origin: { latitude: 38.91872, longitude: -77.23109 },
  })
  assert.equal(searchedNames[0], 'Tyson Corners')
  assert.ok(searchedNames.includes('Tysons Corner'))
})

test('uses state/region qualifier for ambiguous cities and rejects wrong region or unresolved ambiguity', async t => {
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    if (url.pathname === '/api/chat') return new Response(null, { status: 500 })
    if (url.pathname === '/v1/search') {
      const name = (url.searchParams.get('name') ?? '').toLowerCase()
      if (name.startsWith('columbia')) {
        return Response.json({
          results: [
            { name: 'Columbia', admin1: 'South Carolina', country_code: 'US', feature_code: 'PPLA', timezone: 'America/New_York', population: 137000, latitude: 34.0, longitude: -81.03 },
            { name: 'Columbia', admin1: 'Maryland', country_code: 'US', feature_code: 'PPL', timezone: 'America/New_York', population: 104000, latitude: 39.2, longitude: -76.86 },
          ],
        })
      }
      if (name.startsWith('oakridge')) {
        return Response.json({
          results: [
            { name: 'Oakridge', admin1: 'Virginia', country_code: 'US', feature_code: 'PPL', timezone: 'America/New_York', latitude: 38.8, longitude: -77.1 },
            { name: 'Oakridge', admin1: 'North Carolina', country_code: 'US', feature_code: 'PPL', timezone: 'America/New_York', latitude: 36.1, longitude: -80.0 },
          ],
        })
      }
      return Response.json({ results: [] })
    }
    throw new Error('Unexpected fetch: ' + url.href)
  })

  const md = await resolvePostingCities('Columbia (MD)', 'America/New_York')
  assert.equal(md.cities[0].region, 'Maryland')

  await assert.rejects(
    resolvePostingCities('Columbia, ZZ', 'America/New_York'),
    /Could not find "Columbia" in ZZ/i,
  )

  await assert.rejects(
    resolvePostingCities('Oakridge', 'America/New_York'),
    /Multiple locations match "Oakridge"/i,
  )
})

test('validates city names, rejects missing cities without invented coordinates, and surfaces API timeouts/errors', async t => {
  await assert.rejects(resolvePostingCities('   ', 'America/New_York'), /Enter a valid city name/)
  await assert.rejects(resolvePostingCities('12345', 'America/New_York'), /Enter a valid city name/)

  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    if (url.pathname === '/api/chat') return new Response(null, { status: 500 })
    const name = url.searchParams.get('name') ?? ''
    if (name.includes('ZeroCoords')) {
      return Response.json({
        results: [{ name: 'ZeroCoords', admin1: 'Virginia', country_code: 'US', feature_code: 'PPL', latitude: 0, longitude: 0 }],
      })
    }
    if (name.includes('TimeoutCity')) {
      const err = new Error('The operation timed out')
      err.name = 'TimeoutError'
      throw err
    }
    if (name.includes('HttpErrorCity')) {
      return new Response(null, { status: 503 })
    }
    return Response.json({ results: [] })
  })

  await assert.rejects(resolvePostingCities('Nowhereville', 'America/New_York'), /Could not identify the center of Nowhereville/)
  await assert.rejects(resolvePostingCities('ZeroCoords', 'America/New_York'), /Could not identify the center of ZeroCoords/)
  await assert.rejects(resolvePostingCities('TimeoutCity', 'America/New_York'), /City geocoding timed out/)
  await assert.rejects(resolvePostingCities('HttpErrorCity', 'America/New_York'), /City geocoding returned HTTP 503/)
})
