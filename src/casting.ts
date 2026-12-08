import type { Template } from './data'
import { mediaStore } from './media'

const photoFields = [
  { key: 'headshot', label: 'Headshot' },
  { key: 'portrait', label: 'Portrait' },
  { key: 'full-length', label: 'Full-Length Photo' },
] as const

const profiles = [
  { id: 'anika-rao', name: 'Anika Rao', age: 26, sex: 'Female', profession: 'Actress', location: 'Hyderabad', languages: 'Telugu, Hindi, English', skills: 'Contemporary dance, improvisation', bio: 'Screen and stage performer who enjoys character-driven dramas and light comedy.' },
  { id: 'meera-sen', name: 'Meera Sen', age: 34, sex: 'Female', profession: 'Actress', location: 'Kolkata', languages: 'Bengali, Hindi, English', skills: 'Voice acting, classical singing', bio: 'Theatre performer with a background in ensemble work and an interest in independent cinema.' },
  { id: 'zoya-mirza', name: 'Zoya Mirza', age: 29, sex: 'Female', profession: 'Actress', location: 'Mumbai', languages: 'Hindi, Urdu, English', skills: 'Comedy, script reading', bio: 'Screen performer drawn to contemporary comedies and stories about friendship and family.' },
  { id: 'kavya-menon', name: 'Kavya Menon', age: 41, sex: 'Female', profession: 'Actress', location: 'Kochi', languages: 'Malayalam, Tamil, English', skills: 'Stage movement, narration', bio: 'Performer with a theatre background who enjoys ensemble roles and understated character work.' },
  { id: 'tara-noronha', name: 'Tara Noronha', age: 24, sex: 'Female', profession: 'Actress', location: 'Panaji', languages: 'Konkani, Hindi, English', skills: 'Musical theatre, acoustic guitar', bio: 'Musical theatre performer interested in coming-of-age films and live performance.' },
  { id: 'arjun-khanna', name: 'Arjun Khanna', age: 31, sex: 'Male', profession: 'Actor', location: 'Chandigarh', languages: 'Punjabi, Hindi, English', skills: 'Improvisation, stage combat', bio: 'Stage and screen performer who enjoys physical comedy and character-led action roles.' },
  { id: 'dev-narayanan', name: 'Dev Narayanan', age: 38, sex: 'Male', profession: 'Actor', location: 'Chennai', languages: 'Tamil, Telugu, English', skills: 'Voice acting, percussion', bio: 'Performer interested in regional cinema, ensemble dramas, and audio storytelling.' },
  { id: 'imran-qureshi', name: 'Imran Qureshi', age: 45, sex: 'Male', profession: 'Actor', location: 'Lucknow', languages: 'Hindi, Urdu, English', skills: 'Poetry recitation, radio drama', bio: 'Character actor with a stage and voice background, drawn to period stories and family dramas.' },
  { id: 'rohan-bedi', name: 'Rohan Bedi', age: 27, sex: 'Male', profession: 'Actor', location: 'New Delhi', languages: 'Hindi, Punjabi, English', skills: 'Sketch comedy, basketball', bio: 'Performer interested in sketch comedy, short films, and stories about young adulthood.' },
  { id: 'vivek-kulkarni', name: 'Vivek Kulkarni', age: 36, sex: 'Male', profession: 'Actor', location: 'Pune', languages: 'Marathi, Hindi, English', skills: 'Theatre, camera improvisation', bio: 'Screen and theatre performer drawn to grounded dramas and conversational comedy.' },
] as const

const templateFields = [
  { key: 'name', label: 'Name', type: 'Text' },
  { key: 'age', label: 'Age', type: 'Number' },
  { key: 'sex', label: 'Sex', type: 'Text' },
  { key: 'profession', label: 'Profession', type: 'Text' },
  { key: 'location', label: 'Location', type: 'Text' },
  { key: 'languages', label: 'Languages', type: 'Text' },
  { key: 'skills', label: 'Special Skills', type: 'Text' },
  { key: 'bio', label: 'Bio', type: 'Text' },
] as const

const marker = 'castingProfilesInstalled'

export async function seedCastingProfiles() {
  await navigator.locks.request('install-casting-profiles', async () => {
    if ((await chrome.storage.local.get(marker))[marker]) return

    const templates = profiles.map((profile): Template => ({
      id: `casting-${profile.id}`,
      name: profile.name,
      fields: [
        ...templateFields.map(({ key, label, type }) => ({ id: key, label, type, value: String(profile[key]) })),
        ...photoFields.map(({ key, label }) => ({ id: key, label, type: 'Image' as const, value: `casting-${profile.id}-${key}` })),
      ],
    }))

    const photos = await Promise.all(profiles.flatMap(profile => photoFields.map(async ({ key }) => {
      const name = `${profile.id}-${key}.jpg`
      const response = await fetch(chrome.runtime.getURL(`casting/${name}`))
      if (!response.ok) throw new Error(`Could not load the casting photo ${name}.`)
      const blob = await response.blob()
      if (!blob.size || blob.type !== 'image/jpeg') throw new Error(`The casting photo ${name} is invalid.`)
      return { id: `casting-${profile.id}-${key}`, file: new File([blob], name, { type: blob.type }) }
    })))

    await mediaStore.saveBatch(photos)
    const entries = templates.map(template => [`template:${template.id}`, template] as const)
    const existing = await chrome.storage.local.get(entries.map(([key]) => key))
    const additions = Object.fromEntries(entries.filter(([key]) => !(key in existing)))
    await chrome.storage.local.set({ ...additions, [marker]: true })
  })
}
