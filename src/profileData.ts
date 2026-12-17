import { store, type FieldType, type Template, type TemplateField } from './data'
import { mediaStore } from './media'
import { sanitizePostingTitle } from './assistant/postingTitle'

export const profileDetails = [
  ['Age', 'Number'], ['Sex', 'Text'], ['Profession', 'Text'], ['Location', 'Text'],
  ['Languages', 'Text'], ['Special Skills', 'Text'], ['Bio', 'Text'],
] as const

export const templateProfileSections = [
  { title: 'Post content', fields: [
    ['Post title', 'Text'], ['Post category', 'Text'], ['Posting locations', 'Text'],
    ['Audience', 'Text'], ['Post body', 'Text'],
  ] },
  { title: 'Contact and availability', fields: [
    ['Receive email inquiries', 'Checkbox'], ['Receive phone inquiries', 'Checkbox'],
    ['Visit options', 'Text'], ['Work hours', 'Text'],
  ] },
  { title: 'Appearance', fields: [
    ['Race / ethnicity', 'Text'], ['Hair color', 'Text'], ['Grooming', 'Text'],
    ['Breast size', 'Text'], ['Breast type', 'Text'], ['Weight', 'Number'], ['Weight unit', 'Text'],
    ['Height range', 'Text'], ['Height unit', 'Text'], ['Bust', 'Number'], ['Waist', 'Number'],
    ['Hips', 'Number'], ['Measurements unit', 'Text'], ['Piercing', 'Text'], ['Tattoo', 'Text'],
  ] },
  { title: 'Activities and privacy', fields: [
    ['Social activities', 'Text'], ['Intimate activities', 'Text'],
    ['Visible to search engines', 'Checkbox'], ['Include legal disclaimer', 'Checkbox'],
  ] },
] as const satisfies readonly { title: string; fields: readonly (readonly [string, FieldType])[] }[]

export const templateProfileChoices: Readonly<Record<string, readonly string[]>> = {
  'Hair color': ['Black', 'Blonde', 'Brunette (brown)', 'Redhead', 'A funky mix'],
  Grooming: ['Natural', 'Trimmed', 'Shaved'],
  'Breast size': ['Small/petite', 'Medium', 'Large', 'Wow'],
  'Breast type': ['Natural', 'Enhanced'],
  'Weight unit': ['lb', 'kg'],
  'Height unit': ['ft', 'cm'],
  'Measurements unit': ['in', 'cm'],
  Piercing: ['Hidden', 'None', 'Visible'],
  Tattoo: ['None', 'Discreet', 'Very visible or many'],
}

export const templateProfileHints: Readonly<Record<string, string>> = {
  'Posting locations': 'Enter one city and state per line.',
  Audience: 'Enter the applicable options, separated by commas. Options include Men, Women, and Couples.',
  'Visit options': 'Enter the applicable options, such as Incall, Outcall, or both.',
  'Work hours': 'Include the start and end times with AM or PM, or enter 24/7.',
  'Height range': 'Use the height range shown in the destination form.',
  'Social activities': 'Separate selected options with commas.',
  'Intimate activities': 'Use the form’s option labels, separated by commas.',
}

export const profilePhotos = ['Headshot', 'Portrait', 'Full-Length Photo'] as const

export function profileField(label: string, type: FieldType, value = ''): TemplateField {
  return { id: crypto.randomUUID(), label, type, value }
}

export async function saveProfile(profile: Template, uploads: ReadonlyMap<string, File>) {
  const added: string[] = []
  const fields: TemplateField[] = []
  try {
    for (const field of profile.fields) {
      const normalizedField = field.type === 'Text' && field.label.trim().toLowerCase() === 'post title'
        ? { ...field, value: sanitizePostingTitle(field.value) }
        : field
      const file = uploads.get(normalizedField.id)
      if (!file) {
        fields.push(normalizedField)
        continue
      }
      if ((normalizedField.type !== 'Image' && normalizedField.type !== 'Video') || !file.type.startsWith(normalizedField.type.toLowerCase() + '/')) {
        throw new Error(`Choose a valid file for ${normalizedField.label}.`)
      }
      const id = String(await mediaStore.add(file))
      added.push(id)
      fields.push({ ...normalizedField, value: id })
    }
    await store.save('template', { ...profile, fields })
  } catch (error) {
    await Promise.allSettled(added.map(id => mediaStore.remove(id)))
    throw error
  }
}
