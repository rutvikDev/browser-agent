import type { Template, Website } from '../data'

const workflow = /(?:^|\b(?:and|then)\s+)(?:(?:please|can you|could you|i want to)\s+)?(submit|upload|post|publish|fill|use|open|visit|schedule|compare|review|check|draft|add)\s+/gi
const question = /^(?:what|which|where|when|how|tell|show|can|could|give|does|is)\b/i
const siteCue = /^.*\b(?:to|on|at|into|via)\s+([^\n]+)$/i
const profileCue = /^.*\b(?:profile|performer|actor|actress|of|about|for|does|is|did)(?:\s+(?:named|called))?\s+([^\n]+)$/i

export function suggestMessage(input: string, profiles: Template[], websites: Website[]): string[] {
  if (!input || /[\s?!.,;:]$/.test(input)) return []
  // A chained action starts a new completion context.
  const actions = [...input.matchAll(workflow)]
  const action = actions.at(-1)
  const query = question.test(input)
  if (!action && !query) return []
  const verb = action?.[1].toLowerCase()
  const tail = action ? input.slice(action.index + action[0].length) : input
  const explicitSite = /^.*\b(?:website|site|portal|form|url|link)(?:\s+(?:named|called|of|for|to))?\s+([^\n]+)$/i.exec(tail)
  const destination = action && siteCue.exec(tail)
  const profile = profileCue.exec(tail)
  const websiteMode = Boolean(explicitSite || destination || verb === 'open' || verb === 'visit')
  let segment = websiteMode ? explicitSite?.[1] ?? destination?.[1] ?? tail : profile?.[1] ?? tail
  if (!action && !explicitSite && !profile) return []
  // Complete only the current item in a list, preserving everything before it.
  segment = segment.split(/,\s*|\s+(?:and|with|versus|vs\.?|&)\s+/i).at(-1) ?? ''
  const start = input.slice(0, input.length - segment.length)
  const lower = (value: string) => value.toLocaleLowerCase()
  const prefix = lower(segment)
  const names = websiteMode ? websites.filter(site => site.enabled).map(site => site.name) : profiles.map(item => item.name)
  return [...new Set(names)].filter(name => prefix && lower(name).startsWith(prefix) && lower(name) !== prefix)
    .sort((a, b) => a.localeCompare(b)).slice(0, 6).map(name => start + name + ' ')
}
