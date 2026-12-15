import { ollamaCompletion } from './ollama'

type Place = { city: string; region: string; countryCode: string }
type DriveEstimate = { minMinutes: number; maxMinutes: number }
export type PostingCity = Place & { drive?: DriveEstimate }
export type PostingCityOptions = { limit?: number; exclude?: readonly string[]; knownPrimary?: Place }

const maxDriveMinutes = 30
const maxCandidates = 10

function normalized(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase()
}

export function postingCityKey(value: string) {
  return normalized((value.split(',')[0] ?? '').replace(/\s*\([^)]*\)\s*$/, ''))
}

function validPlace(value: unknown): value is Place {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<Place>
  return typeof entry.city === 'string' && Boolean(entry.city.trim()) && entry.city.length <= 100 &&
    typeof entry.region === 'string' && Boolean(entry.region.trim()) && entry.region.length <= 100 &&
    typeof entry.countryCode === 'string' && /^[a-z]{2}$/i.test(entry.countryCode)
}

function parseDrive(value: unknown): DriveEstimate | undefined {
  if (typeof value !== 'string') return
  const match = /^(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?(?:\s*min(?:utes)?)?$/i.exec(value.trim())
  if (!match) return
  const minMinutes = Number(match[1])
  const maxMinutes = Number(match[2] ?? match[1])
  if (minMinutes >= 1 && maxMinutes >= minMinutes && maxMinutes <= maxDriveMinutes) return { minMinutes, maxMinutes }
}

export function formatDriveEstimate(drive: DriveEstimate) {
  return (drive.minMinutes === drive.maxMinutes ? String(drive.maxMinutes) : drive.minMinutes + '–' + drive.maxMinutes) + ' min estimated drive'
}

function knownOverLimit(primary: Place, nearby: Place) {
  // Routes explicitly flagged in the supplied Lancaster driving-time example.
  return normalized(primary.city) === 'lancaster' && normalized(primary.region) === 'pennsylvania' &&
    normalized(nearby.region) === 'pennsylvania' &&
    ['york', 'harrisburg', 'west chester'].includes(normalized(nearby.city))
}

type Candidate = Place & { drive: DriveEstimate }
type DriveCheck = { index?: number; driveMinutes?: unknown }

function localRoadContext(primary: Place) {
  if (normalized(primary.city) !== 'king of prussia' || normalized(primary.region) !== 'pennsylvania') return undefined
  // SEPTA Route 99, PennDOT's Betzwood Bridge project and the National Park Service Valley Forge route map.
  return {
    towns: ['Norristown', 'Phoenixville', 'West Norriton'],
    roads: 'Norristown is about three miles northeast along US 202. West Norriton is across the Schuylkill via the US 422 Betzwood Bridge. ' +
      'PA 23 is the direct road west through Valley Forge to Phoenixville. The National Park Service estimates about 10 minutes for the Valley Forge park to Phoenixville segment alone.',
  }
}

const placeProperties = { city: { type: 'string' }, region: { type: 'string' }, countryCode: { type: 'string' } }
const placeSchema = { type: 'object', additionalProperties: false,
  required: Object.keys(placeProperties), properties: placeProperties }

function driveChecksSchema(candidateCount: number, limit: number) {
  return { type: 'array', maxItems: limit, items: {
    type: 'object', additionalProperties: false, required: ['index', 'driveMinutes'],
    properties: { index: { type: 'integer', minimum: 0, maximum: Math.max(0, candidateCount - 1) }, driveMinutes: { type: 'string' } },
  } }
}

async function recheckDrives(city: string, timezone: string, primary: Place, candidates: Candidate[]) {
  const result = JSON.parse(await ollamaCompletion(
    'Resolve the scheduled city to its full English state or region and two-letter country code. ' +
    'Check that the proposed primary is the same real locality. Then independently estimate one-way driving time from the primary city center to each candidate city center. ' +
    'Use normal off-peak daytime driving, including road connections, highway access, and river crossings. Use localRoads as geographic context when supplied. ' +
    'Do not assume nearby places are within 30 minutes. Report your best range honestly even if over 30 minutes, ' +
    'or omit candidates you cannot estimate confidently. Return each original candidate index once with a minute range string such as "12-18" or "35-45". ' +
    'Do not add or rename places. Do not claim you accessed routing or live traffic data.',
    { scheduledCity: city, timezone, proposedPrimary: primary, localRoads: localRoadContext(primary)?.roads,
      candidates: candidates.map(({ city, region, countryCode }, index) => ({ index, city, region, countryCode })) },
    { attemptTimeoutMs: 95000, schema: { type: 'object', additionalProperties: false, required: ['primary', 'checks'], properties: {
      primary: placeSchema,
      checks: driveChecksSchema(candidates.length, candidates.length),
    } } },
  )) as { primary?: unknown; checks?: DriveCheck[] }
  if (!validPlace(result?.primary) || normalized(result.primary.city) !== normalized(primary.city) ||
    normalized(result.primary.region) !== normalized(primary.region) ||
    normalized(result.primary.countryCode) !== normalized(primary.countryCode)) {
    throw new Error('The two Ollama checks did not agree on the scheduled city and state.')
  }
  const checks = Array.isArray(result?.checks) ? result.checks : []
  return candidates.flatMap((candidate, index) => {
    const matches = checks.filter(check => check?.index === index)
    const second = matches.length === 1 ? parseDrive(matches[0]?.driveMinutes) : undefined
    return second ? [{ ...candidate, drive: {
      minMinutes: Math.min(candidate.drive.minMinutes, second.minMinutes),
      maxMinutes: Math.max(candidate.drive.maxMinutes, second.maxMinutes),
    } }] : []
  })
}

export async function resolveAvailablePostingCities(primary: PostingCity, timezone: string, labels: readonly string[],
  selected: readonly string[], { limit = 4, exclude = [] }: PostingCityOptions = {}) {
  const used = new Set([primary.city, ...selected, ...exclude].map(postingCityKey))
  const available = [...new Set(labels)].map(city => ({ city, region: primary.region, countryCode: primary.countryCode }))
    .filter(place => !used.has(postingCityKey(place.city)) && !knownOverLimit(primary, place))
  if (!available.length) return []
  const checked: Candidate[] = []
  const tried = new Set<string>()
  const needed = Math.max(0, limit - selected.length)
  const context = localRoadContext(primary)
  for (let attempt = 0; attempt < 2 && checked.length < needed; attempt++) {
    const remaining = available.filter(place => !tried.has(place.city))
    if (!remaining.length) break
    const local = remaining.filter(place => context?.towns.includes(place.city))
    const options = attempt === 0 && local.length ? local : remaining
    const availableCities = options.map(place => place.city)
    const result = JSON.parse(await ollamaCompletion(
      'Choose the closest available towns to ' + primary.city + ', ' + primary.region + '. Use only names in availableCities, spelled exactly as listed. ' +
      'Use your knowledge of the local area and road network. Start with nearby suburbs and adjoining towns, not distant large cities. ' +
      'Estimate one-way driving time from the primary city center in normal off-peak daytime traffic. Return up to ten city names and conservative ranges like "10-18". ' +
      'Skip uncertain routes and anything estimated above 30 minutes. Do not claim live routing.',
      { primary, timezone, availableCities, localRoads: context?.roads },
      { attemptTimeoutMs: 95000, schema: { type: 'object', additionalProperties: false, required: ['choices'], properties: {
        choices: { type: 'array', maxItems: maxCandidates, items: { type: 'object', additionalProperties: false,
          required: ['city', 'driveMinutes'], properties: { city: { type: 'string', enum: availableCities }, driveMinutes: { type: 'string' } } } },
      } } },
    )) as { choices?: { city?: unknown; driveMinutes?: unknown }[] }
    const candidates: Candidate[] = []
    for (const choice of (Array.isArray(result?.choices) ? result.choices : []).slice(0, maxCandidates)) {
      const place = options.find(item => typeof choice?.city === 'string' && normalized(item.city) === normalized(choice.city))
      if (!place || tried.has(place.city)) continue
      tried.add(place.city)
      const drive = parseDrive(choice.driveMinutes)
      if (drive) candidates.push({ ...place, drive })
    }
    if (candidates.length) checked.push(...await recheckDrives(primary.city, timezone, primary, candidates))
  }
  return checked
}

export async function resolvePostingCities(city: string, timezone: string,
  { limit = 4, exclude = [], knownPrimary }: PostingCityOptions = {}): Promise<{ cities: PostingCity[]; note?: string }> {
  const result = JSON.parse(await ollamaCompletion(
    'Resolve the scheduled city to its full English state, province, or district name and its ISO 3166-1 alpha-2 country code. ' +
    'Use the schedule time zone as context and preserve the requested locality itself as primary. If knownPrimary is supplied, use its exact state and country. ' +
    'Suggest up to ten real nearby cities or well-known towns, including neighboring states if appropriate. ' +
    'Rank by regional prominence among places confidently within a 30-minute drive. Favor nearby towns over larger cities beyond the limit. ' +
    'Estimate a realistic city-center-to-city-center drive in light traffic from primary. Exclude any city listed in exclude. Use one string of minutes, such as "8-10" or "15". ' +
    'Put the smaller number first. Omit places whose upper estimate exceeds 30 minutes or whose drive time is uncertain. ' +
    'For example, from King of Prussia, Pennsylvania, Wayne, Norristown, and Conshohocken are good candidates, while Reading and Lancaster are too far. ' +
    'For Lancaster, Pennsylvania, consider closer towns such as Lititz, Ephrata, Mount Joy, or Columbia. York, Harrisburg, and West Chester are beyond the limit. ' +
    'From Tysons Corner, Virginia, consider McLean, Vienna, and Falls Church. Use these as examples of proximity, and only suggest places near the requested city. ' +
    'Do not claim live traffic, a map lookup, or verified routing. Return only the structured result.',
    { scheduledCity: city, timezone, knownPrimary, exclude, nearbyLocationsNeeded: limit - 1 },
    { attemptTimeoutMs: 95000, schema: { type: 'object', additionalProperties: false, required: ['primary', 'nearby'], properties: {
      primary: placeSchema,
      nearby: { type: 'array', maxItems: maxCandidates, items: {
        ...placeSchema,
        required: [...placeSchema.required, 'driveMinutes'],
        properties: { ...placeProperties, driveMinutes: { type: 'string' } },
      } },
    } } },
  )) as { primary?: unknown; nearby?: unknown }
  if (!validPlace(result?.primary) || postingCityKey(city) !== postingCityKey(result.primary.city) ||
    (knownPrimary && (normalized(result.primary.region) !== normalized(knownPrimary.region) ||
      normalized(result.primary.countryCode) !== normalized(knownPrimary.countryCode)))) {
    throw new Error('Ollama could not resolve the scheduled city to a state or province.')
  }
  const primary = { ...result.primary, city: result.primary.city.trim(), region: result.primary.region.trim() }
  const seen = new Set([primary.city, ...exclude].map(postingCityKey))
  const candidates: Candidate[] = []
  for (const candidate of (Array.isArray(result.nearby) ? result.nearby : []).slice(0, maxCandidates)) {
    if (!validPlace(candidate) || seen.has(postingCityKey(candidate.city)) || knownOverLimit(primary, candidate)) continue
    const drive = parseDrive((candidate as Place & { driveMinutes?: unknown }).driveMinutes)
    if (!drive) continue
    seen.add(postingCityKey(candidate.city))
    candidates.push({ city: candidate.city.trim(), region: candidate.region.trim(), countryCode: candidate.countryCode, drive })
  }
  try {
    const checked = candidates.length ? await recheckDrives(city, timezone, primary, candidates) : []
    return { cities: [primary, ...checked], note: checked.length < limit - 1
      ? 'Ollama confirmed ' + checked.length + ' of ' + (limit - 1) + ' nearby locations in its initial checks.' : undefined }
  } catch (error) {
    return { cities: [], note: 'The second Ollama location check failed. ' +
      (error instanceof Error ? error.message : String(error)) }
  }
}
