import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_SCHEDULE_TABS,
  MAX_SCHEDULE_SLOTS,
  buildPostingTimeBatches,
  buildPostingTimeSlots,
  filterTemplateEntries,
  findScheduleEntryForSavedTemplate,
  isAllTemplatesUrl,
  isNeverPostedText,
  isPublishPostLabel,
  isTemplateFullyScheduled,
  localDateYmd,
  parseTimeLabelToMinutes,
  templateRunKey,
} from '../src/assistant/postScheduleModel.ts'

const sampleEntries = [
  {
    id: 101,
    rowIndex: 1,
    title: 'Naughty Queen Tania in Carlisle',
    category: 'Female escort',
    lastPosted: 'never posted',
    neverPosted: true,
    createdOn: '2026-12-16',
    scheduleUrl: 'https://skipthegames.com/account/schedule?template_id=101',
    hasScheduleControl: true,
  },
  {
    id: 102,
    rowIndex: 2,
    title: 'Hot & Naughty Tania in Harrisburg',
    category: 'Female escort',
    lastPosted: '2026-12-15 12:55 US/Eastern',
    neverPosted: false,
    createdOn: '2026-12-15',
    scheduleUrl: 'https://skipthegames.com/account/schedule?template_id=102',
    hasScheduleControl: true,
  },
  {
    id: 103,
    rowIndex: 3,
    title: 'Sexy Julia visiting Poughkeepsie today!',
    category: 'Female escort',
    lastPosted: 'never posted',
    neverPosted: true,
    createdOn: '2026-09-23',
    scheduleUrl: 'https://skipthegames.com/account/schedule?template_id=103',
    hasScheduleControl: true,
  },
]

test('isNeverPostedText matches never posted regardless of whitespace or casing', () => {
  assert.equal(isNeverPostedText('never posted'), true)
  assert.equal(isNeverPostedText('  Never   Posted '), true)
  assert.equal(isNeverPostedText('2026-12-15 12:55 US/Eastern'), false)
  assert.equal(isNeverPostedText(''), false)
})

test('isAllTemplatesUrl validates skipthegames all_templates path with or without trailing slash', () => {
  assert.equal(isAllTemplatesUrl('https://skipthegames.com/account/all_templates'), true)
  assert.equal(isAllTemplatesUrl('https://skipthegames.com/account/all_templates/'), true)
  assert.equal(isAllTemplatesUrl('https://skipthegames.com/account/all_templates?sort=last_posted'), true)
  assert.equal(isAllTemplatesUrl('https://skipthegames.com/account/create_your_post'), false)
  assert.equal(isAllTemplatesUrl('https://example.com/account/all_templates'), false)
  assert.equal(isAllTemplatesUrl('not-a-url'), false)
})

test('filterTemplateEntries filters never posted rows, Date created, and search query', () => {
  const neverOnly = filterTemplateEntries(sampleEntries, { neverPostedOnly: true })
  assert.equal(neverOnly.length, 2)
  assert.deepEqual(neverOnly.map(item => item.id), [101, 103])

  const neverToday = filterTemplateEntries(sampleEntries, { neverPostedOnly: true, createdDate: '2026-12-16' })
  assert.equal(neverToday.length, 1)
  assert.equal(neverToday[0].id, 101)

  const allEntries = filterTemplateEntries(sampleEntries, { neverPostedOnly: false })
  assert.equal(allEntries.length, 3)

  const searched = filterTemplateEntries(sampleEntries, { neverPostedOnly: false, query: 'harrisburg' })
  assert.equal(searched.length, 1)
  assert.equal(searched[0].id, 102)
})

test('localDateYmd formats local date as YYYY-MM-DD', () => {
  const sampleDate = new Date(2026, 11, 16, 23, 45, 0)
  assert.equal(localDateYmd(sampleDate), '2026-12-16')
  assert.equal(MAX_SCHEDULE_SLOTS, 15)
  assert.equal(DEFAULT_SCHEDULE_TABS, 4)
})

test('buildPostingTimeSlots and buildPostingTimeBatches cover 08:00 to 20:00 across 4 tabs', () => {
  const slots = buildPostingTimeSlots(8, 20, 15)
  assert.equal(slots.length, 49)
  assert.equal(slots[0], '08:00')
  assert.equal(slots[48], '20:00')

  const batches = buildPostingTimeBatches(4, 15, 8, 20, 15)
  assert.equal(batches.length, 4)
  assert.equal(batches[0].length, 15)
  assert.equal(batches[1].length, 15)
  assert.equal(batches[2].length, 15)
  assert.equal(batches[3].length, 4)
  assert.equal(batches[0][0], '08:00')
  assert.equal(batches[0][14], '11:30')
  assert.equal(batches[1][0], '11:45')
  assert.equal(batches[1][14], '15:15')
  assert.equal(batches[2][0], '15:30')
  assert.equal(batches[2][14], '19:00')
  assert.equal(batches[3][0], '19:15')
  assert.equal(batches[3][3], '20:00')
})

test('parseTimeLabelToMinutes handles 12-hour and 24-hour dropdown labels', () => {
  assert.equal(parseTimeLabelToMinutes('8:00 am'), 8 * 60)
  assert.equal(parseTimeLabelToMinutes('08:15 AM'), 8 * 60 + 15)
  assert.equal(parseTimeLabelToMinutes('12:00 pm'), 12 * 60)
  assert.equal(parseTimeLabelToMinutes('12:30 am'), 30)
  assert.equal(parseTimeLabelToMinutes('3:45 pm'), 15 * 60 + 45)
  assert.equal(parseTimeLabelToMinutes('19:00'), 19 * 60)
  assert.equal(parseTimeLabelToMinutes('Choose Time'), undefined)
})

test('isPublishPostLabel matches Skipthegames publish button variants', () => {
  assert.equal(isPublishPostLabel("The post is good—let's publish it"), true)
  assert.equal(isPublishPostLabel('The post is good—let’s publish it'), true)
  assert.equal(isPublishPostLabel("This post is good - let's publish it"), true)
  assert.equal(isPublishPostLabel('Create template'), false)
})

test('templateRunKey prefers template ID and falls back to title + date', () => {
  assert.equal(templateRunKey({ id: 174815926, title: 'Tania', createdOn: '2026-12-16' }), 'id:174815926')
  assert.equal(templateRunKey({ title: 'Tania in Carlisle', createdOn: '2026-12-16' }), 'title:tania in carlisle|2026-12-16')
})

test('isTemplateFullyScheduled requires published > 0 and all tabs published', () => {
  assert.equal(isTemplateFullyScheduled(undefined), false)
  assert.equal(isTemplateFullyScheduled({ scheduledAt: '2026-12-16T10:00:00Z', tabs: 4, slots: 49, published: 0 }), false)
  assert.equal(isTemplateFullyScheduled({ scheduledAt: '2026-12-16T10:00:00Z', tabs: 4, slots: 49, published: 3 }), false)
  assert.equal(isTemplateFullyScheduled({ scheduledAt: '2026-12-16T10:00:00Z', tabs: 4, slots: 49, published: 4 }), true)
})

test('findScheduleEntryForSavedTemplate matches by savedId first and falls back to normalized title + neverPosted', () => {
  const byId = findScheduleEntryForSavedTemplate(sampleEntries, { savedId: 103, title: 'Different label', date: '2026-12-16' })
  assert.equal(byId?.id, 103)

  const byTitle = findScheduleEntryForSavedTemplate(sampleEntries, { title: '  naughty queen tania in carlisle ', date: '2026-12-16' })
  assert.equal(byTitle?.id, 101)

  const missing = findScheduleEntryForSavedTemplate(sampleEntries, { savedId: 999, title: 'Nonexistent template', date: '2026-12-16' })
  assert.equal(missing, undefined)
})
