export type CityCoordinates = { latitude: number; longitude: number; timezone?: string }
export type CatalogCity = { city: string; region: string; coordinates?: CityCoordinates }
export type CatalogRegion = { name: string; countryCode?: string; cities: CatalogCity[] }
export type PostingCity = CatalogCity & { countryCode: string; drive?: { minMinutes: number; maxMinutes: number; distanceKm?: number } }

export const tysonsCityNames = ['Tysons Corner', 'Tysons', 'Tyson Corners', 'Tyson Corner', 'Tysons Corners']

export function normalized(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').trim().replace(/\s+/g, ' ').toLowerCase()
}

export function scheduledPrimaryCity(value: string) {
  return /^poughkeepsie\s*\/\s*fishkills?$/i.test(value.trim()) ? 'Poughkeepsie' : value
}

export function splitLocation(value: string) {
  const suffix = /\s*\(([^)]+)\)\s*$/.exec(value)
  if (suffix) return { city: value.slice(0, suffix.index).trim(), region: suffix[1].trim() }
  const comma = value.indexOf(',')
  if (comma === -1) return { city: value.trim(), region: '' }
  return { city: value.slice(0, comma).trim(), region: value.slice(comma + 1).trim() }
}

export function postingCityKey(value: string) {
  const key = normalized(scheduledPrimaryCity(splitLocation(value).city))
  return tysonsCityNames.some(name => normalized(name) === key) ? normalized(tysonsCityNames[0]) : key
}

const regions = `
AL|Alabama
AK|Alaska
AZ|Arizona
AR|Arkansas
CA|California
CO|Colorado
CT|Connecticut
DE|Delaware
DC|District of Columbia
FL|Florida
GA|Georgia
HI|Hawaii
ID|Idaho
IL|Illinois
IN|Indiana
IA|Iowa
KS|Kansas
KY|Kentucky
LA|Louisiana
ME|Maine
MD|Maryland
MA|Massachusetts
MI|Michigan
MN|Minnesota
MS|Mississippi
MO|Missouri
MT|Montana
NE|Nebraska
NV|Nevada
NH|New Hampshire
NJ|New Jersey
NM|New Mexico
NY|New York
NC|North Carolina
ND|North Dakota
OH|Ohio
OK|Oklahoma
OR|Oregon
PA|Pennsylvania
RI|Rhode Island
SC|South Carolina
SD|South Dakota
TN|Tennessee
TX|Texas
UT|Utah
VT|Vermont
VA|Virginia
WA|Washington
WV|West Virginia
WI|Wisconsin
WY|Wyoming

AB|Alberta
BC|British Columbia
MB|Manitoba
NB|New Brunswick
NL|Newfoundland and Labrador
NS|Nova Scotia
NT|Northwest Territories
NU|Nunavut
ON|Ontario
PE|Prince Edward Island
QC|Quebec
SK|Saskatchewan
YT|Yukon Territory
`.trim().split('\n\n').flatMap((group, index) => group.split('\n').map(line => {
  const [code, name] = line.split('|')
  return { code, name, countryCode: index === 0 ? 'US' : 'CA' }
}))
const countryNames = new Intl.DisplayNames(['en'], { type: 'region' })
const countryAliases: Record<string, string> = {
  GB: 'United Kingdom', KR: 'Korea, Republic of', VE: 'Venezuela, Bolivarian Republic of',
  VI: 'Virgin Islands, U.S.',
}

export function regionMatches(value: string, region: string, countryCode: string) {
  const left = normalized(value).replace(/[.,]/g, '')
  const right = normalized(region).replace(/[.,]/g, '')
  if (left === right) return true
  if (countryCode === 'US' && ['washington dc', 'district of columbia', 'dc'].includes(left) &&
    ['washington dc', 'district of columbia', 'dc'].includes(right)) return true
  return regions.some(item => item.countryCode === countryCode &&
    [normalized(item.name), normalized(item.code)].includes(left) &&
    [normalized(item.name), normalized(item.code)].includes(right))
}

export function countryRegion(region: string, countryCode: string) {
  const key = normalized(region)
  const alias = countryAliases[countryCode]
  return key === normalized(countryCode) || key === normalized(countryNames.of(countryCode) ?? '') ||
    Boolean(alias && key === normalized(alias))
}

type CoordinateIndex = {
  regions?: Record<string, { name: string; countryCode: string; cities: Record<string, [number, number, string?]> }>
}

export function parsePostingCityCatalog(json: string, cityList: string, coordinatesJson = '{}') {
  const byLocation = new Map<string, PostingCity[]>()
  const mappings = JSON.parse(json.replace(/^\uFEFF/, '')) as Record<string, { cities: (PostingCity & {
    popularityRank?: number; drivingDistanceKm?: number; drivingTimeMinutes?: number
  })[] }>
  if (!mappings || typeof mappings !== 'object' || Array.isArray(mappings)) throw new Error('Invalid template city mappings.')
  for (const [location, entry] of Object.entries(mappings)) {
    const key = postingCityKey(location)
    if (!key || byLocation.has(key) || !Array.isArray(entry?.cities)) throw new Error('Invalid template city mapping for ' + location + '.')
    const cities = entry.cities.map(place => {
      if (typeof place?.city !== 'string' || !place.city.trim() || typeof place.region !== 'string' ||
        !place.region.trim() || typeof place.countryCode !== 'string' || !/^[A-Z]{2}$/.test(place.countryCode)) {
        throw new Error('Invalid template city entry for ' + location + '.')
      }
      const rank = place.popularityRank
      const { drivingDistanceKm, drivingTimeMinutes } = place
      const drive = typeof drivingDistanceKm === 'number' && Number.isFinite(drivingDistanceKm) && drivingDistanceKm >= 0 &&
        typeof drivingTimeMinutes === 'number' && Number.isFinite(drivingTimeMinutes) && drivingTimeMinutes >= 0
        ? { distanceKm: drivingDistanceKm, minMinutes: drivingTimeMinutes, maxMinutes: drivingTimeMinutes } : undefined
      return { rank: typeof rank === 'number' && Number.isSafeInteger(rank) && rank > 0 ? rank : Number.MAX_SAFE_INTEGER,
        city: { city: place.city.trim(), region: place.region.trim(), countryCode: place.countryCode, ...(drive && { drive }) } }
    }).sort((left, right) => left.rank - right.rank).map(({ city }) => city)
    byLocation.set(key, cities)
  }
  const groups = JSON.parse(cityList.replace(/^\uFEFF/, '')) as Record<string, unknown>
  if (!groups || typeof groups !== 'object' || Array.isArray(groups) || !Object.keys(groups).length) {
    throw new Error('Invalid Skipthegames city catalog.')
  }
  const coordinates = JSON.parse(coordinatesJson) as CoordinateIndex
  const catalogRegions = new Map<string, CatalogRegion>()
  for (const [region, entries] of Object.entries(groups)) {
    const key = normalized(region)
    if (!key || catalogRegions.has(key) || !Array.isArray(entries) ||
      entries.some(city => typeof city !== 'string' || !city.trim())) {
      throw new Error('Invalid Skipthegames cities for ' + region + '.')
    }
    const indexed = coordinates.regions?.[key]
    const known = regions.find(item => normalized(item.name) === key)
    const name = indexed?.name ?? known?.name ?? region.trim()
    const countryCode = indexed?.countryCode ?? known?.countryCode
    const cities = entries.map((label: string): CatalogCity => {
      const city = label.trim()
      const point = indexed?.cities?.[city]
      if (!point) return { city, region: name }
      const [latitude, longitude, timezone] = point
      if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
        throw new Error('Invalid coordinates for ' + city + ', ' + name + '.')
      }
      return { city, region: name, coordinates: { latitude, longitude, timezone } }
    })
    catalogRegions.set(key, { name, countryCode, cities })
  }
  const places = [...catalogRegions.values()].flatMap(region => region.cities)
  const mappedPlaces = new Set([...byLocation.values()].flat().map(catalogCityKey))
  return { byLocation, regions: [...catalogRegions.values()], places, mappedPlaces }
}

export function catalogCityKey(place: PostingCity) {
  return JSON.stringify([postingCityKey(place.city), normalized(place.region), place.countryCode])
}

export type PostingCityCatalog = ReturnType<typeof parsePostingCityCatalog>
