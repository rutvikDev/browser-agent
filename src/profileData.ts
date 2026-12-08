import { store, type FieldType, type Template, type TemplateField } from './data'
import { mediaStore } from './media'

export const profileDetails = [
  ['Age', 'Number'], ['Sex', 'Text'], ['Profession', 'Text'], ['Location', 'Text'],
  ['Languages', 'Text'], ['Special Skills', 'Text'], ['Bio', 'Text'],
] as const

export const profilePhotos = ['Headshot', 'Portrait', 'Full-Length Photo'] as const

export function profileField(label: string, type: FieldType, value = ''): TemplateField {
  return { id: crypto.randomUUID(), label, type, value }
}

export async function saveProfile(profile: Template, uploads: ReadonlyMap<string, File>) {
  const added: string[] = []
  const fields: TemplateField[] = []
  try {
    for (const field of profile.fields) {
      const file = uploads.get(field.id)
      if (!file) {
        fields.push(field)
        continue
      }
      if ((field.type !== 'Image' && field.type !== 'Video') || !file.type.startsWith(field.type.toLowerCase() + '/')) {
        throw new Error(`Choose a valid file for ${field.label}.`)
      }
      const id = String(await mediaStore.add(file))
      added.push(id)
      fields.push({ ...field, value: id })
    }
    await store.save('template', { ...profile, fields })
  } catch (error) {
    await Promise.allSettled(added.map(id => mediaStore.remove(id)))
    throw error
  }
}
