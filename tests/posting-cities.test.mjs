import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const moduleUrl = new URL('../src/assistant/postingCities.ts', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(context.parentURL === moduleUrl && specifier === './ollama' ? './ollama.ts' : specifier, context)
  },
})
const { postingCityKey, resolvePickerPostingCities, resolvePostingCities, splitPostingCities } = await import(moduleUrl)
hooks.deregister()

globalThis.chrome = {
  declarativeNetRequest: { updateSessionRules: async () => {} },
  runtime: { id: 'posting-cities-test', getPlatformInfo: async () => ({}) },
}

const place = city => ({ city, region: 'Pennsylvania', countryCode: 'US' })

test('routes the combined Poughkeepsie/Fishkills location using the two New York cities', async t => {
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    if (url.pathname === '/api/chat') return new Response(null, { status: 500 })
    if (url.pathname === '/v1/search') {
      const name = url.searchParams.get('name')
      assert.match(name, /^(Poughkeepsie|Fishkill), New York$/)
      const [city] = name.split(',')
      const primary = city === 'Poughkeepsie'
      return Response.json({ results: [{ name: city, admin1: 'New York', country_code: 'US', feature_code: 'PPL',
        latitude: primary ? 41.70037 : 41.53565, longitude: primary ? -73.92097 : -73.89903 }] })
    }
    assert.match(url.pathname, /-73\.92097,41\.70037;-73\.89903,41\.53565$/)
    return Response.json({ code: 'Ok', durations: [[1100]], distances: [[19000]] })
  })
  const { cities } = await resolvePostingCities('Poughkeepsie/Fishkills', 'America/New_York')
  assert.deepEqual(cities.map(city => city.city), ['Poughkeepsie', 'Fishkill'])
  assert.equal(postingCityKey('Poughkeepsie/Fishkills'), postingCityKey('Poughkeepsie'))
  assert.notEqual(postingCityKey('Poughkeepsie/Fishkills'), postingCityKey('Fishkill'))
})

test('resolves Tyson Corners to the Virginia center and excludes alternate names from nearby cities', async t => {
  const virginia = city => ({ city, region: 'Virginia', countryCode: 'US' })
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input)
    if (url.pathname === '/api/chat') return Response.json({ message: { content: JSON.stringify({
      primary: virginia('Tysons'), nearby: [virginia('Tyson Corners'), virginia('Vienna')],
    }) } })
    if (url.pathname === '/v1/search') {
      const name = url.searchParams.get('name')
      assert.match(name, /^(Tysons Corner|Vienna), Virginia$/)
      const tysons = name.startsWith('Tysons')
      return Response.json({ results: [{ name: name.split(',')[0], admin1: 'Virginia', country_code: 'US', feature_code: 'PPL',
        latitude: tysons ? 38.91872 : 38.90122, longitude: tysons ? -77.23109 : -77.26526 }] })
    }
    assert.match(url.pathname, /-77\.23109,38\.91872;-77\.26526,38\.90122$/)
    return Response.json({ code: 'Ok', durations: [[600]], distances: [[6000]] })
  })
  const { cities } = await resolvePostingCities('Tyson Corners', 'America/New_York')
  assert.deepEqual(cities.map(city => city.city), ['Tysons Corner', 'Vienna'])
  assert.equal(postingCityKey('Tysons Corner (Virginia)'), postingCityKey('Tyson Corners'))
})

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
