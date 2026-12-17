const titlePatterns = [
  ['😍', 'Super Sexy'],
  ['😈', 'Naughty Queen'],
  ['🔥', 'Wild & Hot'],
  ['🥵', 'Smoking Hot'],
  ['💋', 'Sensual Beauty'],
  ['❤️‍🔥', 'Seductive Diva'],
  ['😈', 'Hot & Naughty'],
  ['💦', 'Desire Queen'],
  ['🔥', 'Irresistibly Sexy'],
  ['😘', 'Bedroom Eyes'],
  ['🥵', 'Steamy Fantasy'],
  ['😈', 'Your Secret Desire'],
  ['💋', 'Sultry & Sensual'],
] as const

const ADULT_18_EMOJI_PATTERN = /\u{1F51E}[\uFE0E\uFE0F]?/gu

export function sanitizePostingTitle(value: string): string {
  return value.replace(ADULT_18_EMOJI_PATTERN, '').replace(/ {2,}/g, ' ').trim()
}

function formattedTitle([emoji, style]: typeof titlePatterns[number], name: string, city: string) {
  const edge = emoji.repeat(2)
  return `${edge}${style} ${name} in ${city} !!${edge}`
}

function titleFits(value: string) {
  return value.length <= 100 && !/[<>*\r\n]/.test(value) && !/\u{1F51E}/u.test(value)
}

export function postingTitle({ name, city, titleIndex = 0 }: { name: string; city: string; titleIndex?: number }) {
  const cleanName = sanitizePostingTitle(name)
  const cleanCity = sanitizePostingTitle(city)
  if (!cleanName || !cleanCity) throw new Error('The model name and location do not fit a template title.')
  const start = titleIndex % titlePatterns.length
  const ordered = [...titlePatterns.slice(start), ...titlePatterns.slice(0, start)]
  const title = ordered.map(pattern => sanitizePostingTitle(formattedTitle(pattern, cleanName, cleanCity))).find(titleFits)
  if (!title) throw new Error('The model name and location do not fit a template title.')
  return title
}

export function postingTitleName(title: string) {
  const text = title.trim().replace(/^[\p{Extended_Pictographic}\p{Cf}\uFE0E\uFE0F\s]+/u, '')
  const pattern = titlePatterns.find(([, style]) => text.toLowerCase().startsWith(style.toLowerCase() + ' '))
  if (pattern) return /^(.+?)\s+in\s+.+?!{1,2}/i.exec(text.slice(pattern[1].length + 1))?.[1].trim()
}

function normalized(value: string) {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

export function validPostingTitle(value: unknown, name: string, city: string): value is string {
  if (typeof value !== 'string' || !titleFits(value)) return false
  const cleanName = sanitizePostingTitle(name)
  const cleanCity = sanitizePostingTitle(city)
  if (!cleanName || !cleanCity) return false
  if (titlePatterns.some(pattern => value === formattedTitle(pattern, cleanName, cleanCity))) return true
  const motif = '(?:❤️‍🔥|❤️|❤|🔥|😍|💋|💖|😘|🥰)'
  const match = new RegExp('^(?:' + motif + ' *){1,4}(.+?!{1,2}) *(?:' + motif + ' *){1,4}$', 'u').exec(value)
  if (!match?.[1]) return false
  const content = normalized(match[1]).replace(/!{1,2}$/, '')
  return ['Sexy', 'Lovely', 'Gorgeous', 'All American'].some(style => ['in', 'visiting'].some(verb =>
    content === normalized(style + ' ' + cleanName + ' ' + verb + ' ' + cleanCity + ' today')))
}
