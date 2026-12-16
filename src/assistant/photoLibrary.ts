export type VisualSample = { bits: boolean[]; luma: number[] }

const privateDocPattern =
  /\b(?:id|pass\d*|passport|verif(?:i?ca?tion|y)|licen[cs]e|holding|hold|selfie|trust\s*link|document)\b|^(?:front|back)\.[^.]+$|^(?:front|back)\s+\w+\.[^.]+$|^\w+\s+(?:front|back)\.[^.]+$/i

export function isPrivateDocPath(part: string) {
  return privateDocPattern.test(part.replace(/[_-]+/g, ' ').trim())
}

const sequentialImagePattern = /^\d+\.[^.]+$/

export function isSequentialImageName(name: string) {
  return sequentialImagePattern.test(name.trim())
}

export function sequentialNumber(name: string) {
  return Number(/^\d+/.exec(name.trim())?.[0] ?? 0)
}

function words(value: string): string[] {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/\p{L}+|\d+/gu) ?? []
}

function fromLocation(tokens: readonly string[]) {
  const index = tokens.indexOf('from')
  return index >= 0 ? tokens.slice(index + 1).join(' ') : ''
}

export function photosForModelFolder<T extends { name: string; webkitRelativePath: string }>(files: readonly T[], modelName: string) {
  const modelTokens = words(modelName)
  const fullName = modelTokens.join(' ')
  const shortName = words(modelName.split(/\s+from\s+/i)[0] ?? modelName).join(' ')
  const givenName = modelTokens[0]
  const modelOrigin = fromLocation(modelTokens)
  const folders = new Map<string, { rank: number; files: T[] }>()
  const privateFiles: T[] = []

  for (const file of files) {
    const parts = file.webkitRelativePath.split('/').filter(Boolean)
    if (parts.some(isPrivateDocPath) || isPrivateDocPath(file.name)) {
      privateFiles.push(file)
      continue
    }
    const folderParts = parts.slice(0, -1)
    const ranks = folderParts.map((part): number => {
      const tokens = words(part)
      const label = tokens.join(' ')
      if (!label || !givenName) return 0
      if (label === fullName) return 4
      if (label === shortName) return 3
      const partOrigin = fromLocation(tokens)
      if (modelOrigin && partOrigin && modelOrigin !== partOrigin) return 0
      if (tokens[0] === givenName && tokens.slice(1).every(token => /^(?:photos?|pics|images?|\d+)$/.test(token))) return 2
      return tokens[0] === givenName ? 1 : 0
    })
    const rank = Math.max(0, ...ranks)
    if (rank) {
      const folder = folderParts.slice(0, ranks.indexOf(rank) + 1).join('/')
      const group = folders.get(folder) ?? { rank, files: [] }
      group.files.push(file)
      folders.set(folder, group)
    }
  }

  const highest = Math.max(0, ...[...folders.values()].map(folder => folder.rank))
  const matching = [...folders.values()].filter(folder => folder.rank === highest)
  const folderFiles = matching.length === 1 ? matching[0]!.files : []
  const candidates = folderFiles
    .filter(file => isSequentialImageName(file.name))
    .sort((a, b) => sequentialNumber(a.name) - sequentialNumber(b.name) || a.name.localeCompare(b.name))
  return {
    candidates,
    folderFileCount: folderFiles.length,
    ambiguous: matching.length > 1,
    privateFiles,
  }
}

export function photoSample(hash: ArrayLike<number>, luma: ArrayLike<number>): VisualSample {
  const light = (pixels: ArrayLike<number>, offset: number) => 3 * pixels[offset]! + 6 * pixels[offset + 1]! + pixels[offset + 2]!
  return {
    bits: Array.from({ length: 64 }, (_, index) => {
      const offset = (index + Math.floor(index / 8)) * 4
      return light(hash, offset) > light(hash, offset + 4)
    }),
    luma: Array.from({ length: 256 }, (_, index) => light(luma, index * 4) / 10),
  }
}

export function samePhotoSample(first: VisualSample, second: VisualSample) {
  let difference = 0
  for (let index = 0; index < first.bits.length; index++) {
    if (first.bits[index] !== second.bits[index] && ++difference > 3) return false
  }
  const lumaDifference = first.luma.reduce((sum, light, index) => sum + Math.abs(light - second.luma[index]!), 0)
  return lumaDifference <= 22 * first.luma.length
}

export function shuffleItems<T>(items: readonly T[], random = defaultRandom): T[] {
  const copy = [...items]
  for (let index = copy.length - 1; index > 0; index--) {
    const pick = Math.floor(random() * (index + 1))
    ;[copy[index], copy[pick]] = [copy[pick]!, copy[index]!]
  }
  return copy
}

function defaultRandom() {
  if (globalThis.crypto?.getRandomValues) {
    const buffer = new Uint32Array(1)
    globalThis.crypto.getRandomValues(buffer)
    return buffer[0]! / 4294967296
  }
  return Math.random()
}

export const photosPerFirstTemplate = 3

/**
 * Selects sequential photos for Template 1 (up to 3) or Template 2 (all remaining unused photos).
 * When the caller supplies a randomly shuffled pool, Template 1 takes 3 random sequential
 * photos and Template 2 receives the remaining sequential photos.
 */
export function photosForTemplate<T extends { fingerprints: readonly string[] }>(
  photos: readonly T[],
  number: 1 | 2,
  otherFingerprints: readonly string[] = [],
  previousFingerprints: readonly string[] = [],
) {
  const used = new Set(otherFingerprints)
  const previous = new Set(previousFingerprints)
  const unused = photos.filter(photo => !photo.fingerprints.some(key => used.has(key)))
  if (previous.size) {
    const kept = unused.filter(photo => photo.fingerprints.some(key => previous.has(key)))
    return number === 1 ? kept.slice(0, photosPerFirstTemplate) : kept
  }
  return number === 1 ? unused.slice(0, photosPerFirstTemplate) : unused
}
