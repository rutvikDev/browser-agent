import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const registryModule = new URL('../src/assistant/templateRegistry.ts', import.meta.url).href
const scheduleModule = new URL('../src/assistant/skipTheGamesSchedule.ts', import.meta.url).href
const modelScheduleModule = new URL('../src/assistant/modelSchedule.ts', import.meta.url).href

const srcRoot = new URL('../src/', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(srcRoot) && specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
      return nextResolve(specifier + '.ts', context)
    }
    return nextResolve(specifier, context)
  },
})

const {
  TEMPLATE_SAVES_STORAGE_KEY,
  ensureTemplateWithDedup,
  extractTitleModelAndCity,
  findExistingSavedTemplate,
  findMatchingAccountTemplate,
  readTemplateSaves,
  templateIdentityKey,
  templatePairLockName,
} = await import(registryModule)

const { modelsForDate } = await import(modelScheduleModule)
const {
  POST_SCHEDULE_STORAGE_KEY,
  scheduleSavedTemplate,
  updatePostScheduleState,
} = await import(scheduleModule)

hooks.deregister()

function installMockChromeStorage(initial = {}) {
  const store = new Map(Object.entries(initial).map(([key, value]) => [key, structuredClone(value)]))
  globalThis.chrome = {
    storage: {
      local: {
        async get(keys) {
          if (keys === null || keys === undefined) {
            return Object.fromEntries([...store.entries()].map(([k, v]) => [k, structuredClone(v)]))
          }
          const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys)
          const out = {}
          for (const key of list) {
            if (store.has(key)) out[key] = structuredClone(store.get(key))
          }
          return out
        },
        async set(values) {
          for (const [key, value] of Object.entries(values)) {
            store.set(key, structuredClone(value))
          }
        },
        async remove(keys) {
          const list = Array.isArray(keys) ? keys : [keys]
          for (const key of list) store.delete(key)
        },
        async clear() {
          store.clear()
        },
      },
    },
    permissions: {
      async contains() {
        return true
      },
    },
    runtime: { id: 'template-dedup-test', getPlatformInfo: async () => ({}) },
  }
  return store
}

test('Test 1: First-time template creation creates exactly one template when none exists', async () => {
  const store = installMockChromeStorage()
  let createCalls = 0

  const result = await ensureTemplateWithDedup(
    {
      platform: 'skipthegames',
      date: '2026-12-17',
      modelId: '42',
      modelName: 'Tania',
      scheduledCity: 'Carlisle',
      number: 1,
    },
    {
      loadAccountTemplates: async () => [],
      createTemplate: async () => {
        createCalls++
        return {
          city: 'Carlisle',
          savedId: 9001,
          title: '😈😈Naughty Queen Tania in Carlisle !!😈😈',
          previousIds: [],
        }
      },
    },
  )

  assert.equal(result.reused, false)
  assert.equal(createCalls, 1)
  assert.equal(result.save.savedId, 9001)
  assert.equal(result.save.modelId, '42')
  assert.equal(result.save.scheduledCity, 'Carlisle')

  const saved = store.get(TEMPLATE_SAVES_STORAGE_KEY)
  assert.equal(saved.date, '2026-12-17')
  assert.equal(saved.entries.length, 1)
  assert.equal(saved.entries[0].savedId, 9001)
})

test('Test 2a: Duplicate template request reuses saved template despite casing and whitespace differences', async () => {
  const store = installMockChromeStorage()
  let createCalls = 0

  const first = await ensureTemplateWithDedup(
    {
      platform: 'skipthegames',
      date: '2026-12-17',
      modelId: '42',
      modelName: 'Tania',
      scheduledCity: 'Carlisle',
      number: 1,
    },
    {
      createTemplate: async () => {
        createCalls++
        return {
          city: 'Carlisle',
          savedId: 9001,
          title: '😈😈Naughty Queen Tania in Carlisle !!😈😈',
          previousIds: [],
          photoBadge: 'Uploaded 4 of 4 selected photos.',
        }
      },
    },
  )

  const second = await ensureTemplateWithDedup(
    {
      platform: 'skipthegames',
      date: '2026-12-17',
      modelId: ' 42 ',
      modelName: '  tania  ',
      scheduledCity: '  carlisle  ',
      number: 1,
    },
    {
      createTemplate: async () => {
        createCalls++
        return {
          city: 'carlisle',
          savedId: 9999,
          title: 'Should not be created',
          previousIds: [],
        }
      },
    },
  )

  assert.equal(first.reused, false)
  assert.equal(second.reused, true)
  assert.equal(createCalls, 1)
  assert.equal(second.save.savedId, 9001)
  assert.equal(second.save.photoBadge, 'Uploaded 4 of 4 selected photos.')
  assert.equal(store.get(TEMPLATE_SAVES_STORAGE_KEY).entries.length, 1)
})

test('Test 2b: Duplicate template already on Skipthegames account list is reused without creating a copy', async () => {
  const store = installMockChromeStorage()
  let createCalls = 0

  const result = await ensureTemplateWithDedup(
    {
      platform: 'skipthegames',
      date: '2026-12-17',
      modelId: '42',
      modelName: 'Tania',
      scheduledCity: 'Carlisle',
      number: 1,
    },
    {
      loadAccountTemplates: async () => [
        // Historical template from an earlier date should NOT be confused with today's duplicate
        { id: 100, title: '😈😈Naughty Queen Tania in Carlisle !!😈😈', createdOn: '2026-12-10' },
        // Today's existing template on Skipthegames
        { id: 505, title: '😍😍Super Sexy Tania in Carlisle !!😍😍', createdOn: '2026-12-17' },
      ],
      createTemplate: async () => {
        createCalls++
        return {
          city: 'Carlisle',
          savedId: 7777,
          title: 'Should not create duplicate',
          previousIds: [],
        }
      },
    },
  )

  assert.equal(result.reused, true)
  assert.equal(createCalls, 0)
  assert.equal(result.save.savedId, 505)
  assert.equal(result.save.title, '😍😍Super Sexy Tania in Carlisle !!😍😍')
  assert.equal(store.get(TEMPLATE_SAVES_STORAGE_KEY).entries.length, 1)
})

test('Test 3: Different model, city, template type, or date creates a separate template', async () => {
  const store = installMockChromeStorage()
  let nextId = 1000

  const createVariant = async (overrides) => ensureTemplateWithDedup(
    {
      platform: 'skipthegames',
      date: '2026-12-17',
      modelId: '42',
      modelName: 'Tania',
      scheduledCity: 'Carlisle',
      number: 1,
      ...overrides,
    },
    {
      loadAccountTemplates: async () => [
        { id: 900, title: '😈😈Naughty Queen Tania in Carlisle !!😈😈', createdOn: '2026-12-10' },
      ],
      createTemplate: async () => {
        const id = ++nextId
        return {
          city: overrides.city ?? overrides.scheduledCity ?? 'Carlisle',
          savedId: id,
          title: `Template ${id}`,
          previousIds: [],
        }
      },
    },
  )

  const base = await createVariant({})
  const diffType = await createVariant({ number: 2, city: 'Harrisburg' })
  const diffModel = await createVariant({ modelId: '43', modelName: 'Julia' })
  const diffCity = await createVariant({ scheduledCity: 'Allentown' })
  // Historical template from 2026-12-10 does not block creating today's (2026-12-17) template,
  // and a different date (2026-12-18) creates its own template.
  const diffDate = await createVariant({ date: '2026-12-18' })

  assert.equal(base.reused, false)
  assert.equal(diffType.reused, false)
  assert.equal(diffModel.reused, false)
  assert.equal(diffCity.reused, false)
  assert.equal(diffDate.reused, false)
  assert.equal(new Set([base, diffType, diffModel, diffCity, diffDate].map(r => r.save.savedId)).size, 5)
  // Store for 2026-12-18 overwrites date bucket in TEMPLATE_SAVES_STORAGE_KEY (matching Scheduler behavior)
  assert.equal(store.get(TEMPLATE_SAVES_STORAGE_KEY).date, '2026-12-18')
})

test('Test 4: Repeated scheduled runs reuse the existing template and still execute scheduling normally', async () => {
  installMockChromeStorage()
  let createCalls = 0
  let scheduleBatchCalls = 0

  // Mock chrome.tabs + chrome.scripting for openScheduleBatchForTemplate inside scheduleSavedTemplate
  const createdTabs = []
  globalThis.chrome.tabs = {
    async create({ url }) {
      const id = 100 + createdTabs.length
      const tab = { id, url, status: 'complete' }
      createdTabs.push(tab)
      return { ...tab }
    },
    async get(tabId) {
      const tab = createdTabs.find(t => t.id === tabId)
      return tab ? { ...tab } : { id: tabId, url: 'https://skipthegames.com/account/schedule?template_id=501', status: 'complete' }
    },
    async update(tabId, patch) {
      const tab = createdTabs.find(t => t.id === tabId)
      if (tab) Object.assign(tab, patch)
      return { id: tabId, ...patch }
    },
  }
  globalThis.chrome.scripting = {
    async executeScript(details) {
      if (details.world !== 'MAIN') {
        return [{ result: false }]
      }
      scheduleBatchCalls++
      const tab = createdTabs.find(t => t.id === details.target?.tabId)
      if (tab) tab.url = 'https://skipthegames.com/account/schedule/published?template_id=501'
      return [{
        result: {
          initialSlots: 1,
          finalSlots: 15,
          clicksPerformed: 14,
          totalSelects: 15,
          filled: 15,
          unmatched: [],
          published: true,
        },
      }]
    },
  }

  const cachedScan = {
    tabId: 10,
    scannedAt: '2026-12-17T08:00:00.000Z',
    entries: [{
      id: 501,
      rowIndex: 1,
      title: '😈😈Naughty Queen Tania in Carlisle !!😈😈',
      category: 'Female escort',
      lastPosted: 'never posted',
      neverPosted: true,
      createdOn: '2026-12-17',
      scheduleUrl: 'https://skipthegames.com/account/schedule?template_id=501',
      hasScheduleControl: true,
    }],
  }

  // Run 1: Template already exists on Skipthegames; reuse it and execute scheduling
  const prep1 = await ensureTemplateWithDedup(
    {
      platform: 'skipthegames',
      date: '2026-12-17',
      modelId: '42',
      modelName: 'Tania',
      scheduledCity: 'Carlisle',
      number: 1,
    },
    {
      loadAccountTemplates: async () => [{ id: 501, title: '😈😈Naughty Queen Tania in Carlisle !!😈😈', createdOn: '2026-12-17' }],
      createTemplate: async () => {
        createCalls++
        throw new Error('Should not create duplicate template')
      },
    },
  )
  assert.equal(prep1.reused, true)
  assert.equal(createCalls, 0)

  const sched1 = await scheduleSavedTemplate(
    { savedId: prep1.save.savedId, title: prep1.save.title, date: '2026-12-17' },
    { cachedScan, focusFirstTab: false, autoPublish: true },
  )
  assert.equal(sched1.skippedAlreadyScheduled, false)
  assert.equal(sched1.outcome.totalPublished, 4)
  assert.equal(scheduleBatchCalls, 4)

  // Run 2: Simulate a subsequent scheduled run where scheduledRecords is cleared for the new run;
  // template is still reused (not recreated) and scheduled run executes normally again.
  await updatePostScheduleState(current => ({ ...current, scheduledRecords: {} }))
  const prep2 = await ensureTemplateWithDedup(
    {
      platform: 'skipthegames',
      date: '2026-12-17',
      modelId: '42',
      modelName: 'Tania',
      scheduledCity: 'Carlisle',
      number: 1,
    },
    {
      loadAccountTemplates: async () => [{ id: 501, title: '😈😈Naughty Queen Tania in Carlisle !!😈😈', createdOn: '2026-12-17' }],
      createTemplate: async () => {
        createCalls++
        throw new Error('Should not create duplicate template')
      },
    },
  )
  assert.equal(prep2.reused, true)
  assert.equal(prep2.save.savedId, 501)
  assert.equal(createCalls, 0)

  const sched2 = await scheduleSavedTemplate(
    { savedId: prep2.save.savedId, title: prep2.save.title, date: '2026-12-17' },
    { cachedScan, focusFirstTab: false, autoPublish: true },
  )
  assert.equal(sched2.skippedAlreadyScheduled, false)
  assert.equal(sched2.outcome.totalPublished, 4)
  assert.equal(scheduleBatchCalls, 8)
  assert.ok(globalThis.chrome.storage.local)
  const postState = await globalThis.chrome.storage.local.get(POST_SCHEDULE_STORAGE_KEY)
  assert.equal(postState[POST_SCHEDULE_STORAGE_KEY].scheduledRecords['id:501'].published, 4)
})

test('Test 5: Concurrent template requests for the same identity serialize and create only one record', async () => {
  const store = installMockChromeStorage()
  let createCalls = 0

  const requestA = ensureTemplateWithDedup(
    {
      platform: 'skipthegames',
      date: '2026-12-17',
      modelId: '42',
      modelName: 'Tania',
      scheduledCity: 'Carlisle',
      number: 1,
    },
    {
      loadAccountTemplates: async () => [],
      createTemplate: async () => {
        createCalls++
        await new Promise(resolve => setTimeout(resolve, 40))
        return {
          city: 'Carlisle',
          savedId: 4201,
          title: '😈😈Naughty Queen Tania in Carlisle !!😈😈',
          previousIds: [],
        }
      },
    },
  )

  const requestB = ensureTemplateWithDedup(
    {
      platform: 'skipthegames',
      date: '2026-12-17',
      modelId: '42',
      modelName: '  TANIA ',
      scheduledCity: 'carlisle ',
      number: 1,
    },
    {
      loadAccountTemplates: async () => [],
      createTemplate: async () => {
        createCalls++
        return {
          city: 'carlisle',
          savedId: 4202,
          title: 'Duplicate that must never be created',
          previousIds: [],
        }
      },
    },
  )

  const [resA, resB] = await Promise.all([requestA, requestB])
  assert.equal(createCalls, 1)
  assert.equal(resA.reused, false)
  assert.equal(resB.reused, true)
  assert.equal(resA.save.savedId, 4201)
  assert.equal(resB.save.savedId, 4201)
  assert.equal(store.get(TEMPLATE_SAVES_STORAGE_KEY).entries.length, 1)
})

test('Test 6: Existing legacy saved template records stay compatible and are reused without unexpected deletion', async () => {
  const legacyEntries = [
    {
      key: JSON.stringify(['2026-12-17', '42', 'Carlisle', 1]),
      model: 'Tania',
      city: 'Carlisle',
      number: 1,
      savedId: 3001,
      title: '😈😈Naughty Queen Tania in Carlisle !!😈😈',
      previousIds: [100],
      photoBadge: 'Uploaded 4 of 4 selected photos.',
    },
    {
      key: JSON.stringify(['2026-12-17', '42', 'Carlisle', 2]),
      model: 'Tania',
      city: 'Harrisburg',
      number: 2,
      savedId: 3002,
      title: '🔥🔥Wild & Hot Tania in Harrisburg !!🔥🔥',
      previousIds: [100],
    },
    {
      key: JSON.stringify(['2026-12-17', '99', 'Reading', 1]),
      model: 'Julia',
      city: 'Reading',
      number: 1,
      savedId: 3003,
      title: '💋💋Sensual Beauty Julia in Reading !!💋💋',
      previousIds: [],
    },
  ]

  const store = installMockChromeStorage({
    [TEMPLATE_SAVES_STORAGE_KEY]: {
      date: '2026-12-17',
      entries: legacyEntries,
    },
  })

  const saved = await readTemplateSaves()
  assert.ok(saved)

  // Normalized lookup finds Template 2 legacy entry using scheduledCity from key even though entry.city is Harrisburg
  const matchedSecond = findExistingSavedTemplate(saved.entries, saved.date, {
    platform: 'skipthegames',
    date: '2026-12-17',
    modelId: '42',
    modelName: 'tania',
    scheduledCity: 'carlisle ',
    number: 2,
  })
  assert.equal(matchedSecond?.savedId, 3002)

  let createCalls = 0
  const reusedFirst = await ensureTemplateWithDedup(
    {
      platform: 'skipthegames',
      date: '2026-12-17',
      modelId: '42',
      modelName: 'Tania',
      scheduledCity: 'Carlisle',
      number: 1,
    },
    {
      createTemplate: async () => {
        createCalls++
        throw new Error('Should reuse legacy template')
      },
    },
  )

  assert.equal(createCalls, 0)
  assert.equal(reusedFirst.reused, true)
  assert.equal(reusedFirst.save.savedId, 3001)
  assert.equal(store.get(TEMPLATE_SAVES_STORAGE_KEY).entries.length, 3)
  assert.equal(store.get(TEMPLATE_SAVES_STORAGE_KEY).entries[2].savedId, 3003)
})

test('Identity helpers normalize titles, cities, and schedule rows accurately', () => {
  assert.deepEqual(extractTitleModelAndCity('😈😈Naughty Queen Tania in Carlisle !!😈😈'), {
    model: 'Tania',
    city: 'Carlisle',
  })
  assert.deepEqual(extractTitleModelAndCity('Sexy Julia visiting Poughkeepsie today!'), {
    model: 'Julia',
    city: 'Poughkeepsie',
  })
  assert.deepEqual(extractTitleModelAndCity('Hot & Naughty Tania in Harrisburg'), {
    model: 'Tania',
    city: 'Harrisburg',
  })

  const keyA = templateIdentityKey({
    date: '2026-12-17',
    modelId: '42',
    modelName: 'Tania',
    scheduledCity: 'Carlisle',
    number: 1,
  })
  const keyB = templateIdentityKey({
    date: '2026-12-17',
    modelId: ' 42 ',
    modelName: 'tania',
    scheduledCity: ' carlisle (PA) ',
    number: 1,
  })
  assert.equal(keyA, keyB)
  assert.equal(
    templatePairLockName({ date: '2026-12-17', modelId: '42', modelName: 'Tania', scheduledCity: 'Carlisle' }),
    templatePairLockName({ date: '2026-12-17', modelId: '42', modelName: 'tania', scheduledCity: '  carlisle  ' }),
  )

  const match = findMatchingAccountTemplate(
    [
      { id: 10, title: '😈😈Naughty Queen Tania in Carlisle !!😈😈', createdOn: '2026-12-16' },
      { id: 11, title: '😈😈Naughty Queen Tania in Carlisle !!😈😈', createdOn: '2026-12-17' },
      { id: 12, title: '😈😈Naughty Queen Tania in Carlisle !!😈😈', createdOn: '2026-12-17' },
    ],
    { date: '2026-12-17', modelName: '  tania ', city: 'carlisle ' },
    new Set([11]),
  )
  assert.equal(match?.id, 12)

  const models = modelsForDate(
    {
      timezone: 'America/New_York',
      from: '2026-12-17',
      to: '2026-12-17',
      schedules: [
        { model: { id: '42', name: 'Tania' }, date: '2026-12-17', location: 'New York' },
        { model: { id: ' 42 ', name: 'Tania' }, date: '2026-12-17', location: 'new   york' },
      ],
    },
    '2026-12-17',
  )
  assert.equal(models.length, 1)
  assert.deepEqual(models[0].locations, ['New York'])
})

test('ensureTemplateWithDedup strips 18+ emoji from reused saved and account titles without altering unrelated saves', async () => {
  const store = installMockChromeStorage({
    [TEMPLATE_SAVES_STORAGE_KEY]: {
      date: '2026-12-17',
      entries: [
        {
          key: 'saved-legacy-1',
          platform: 'skipthegames',
          modelId: '42',
          scheduledCity: 'Carlisle',
          model: 'Tania',
          city: 'Carlisle',
          number: 1,
          savedId: 901,
          title: '🔞🔞Super Sexy Tania in Carlisle !!🔞🔞',
          previousIds: [],
        },
        {
          key: 'unrelated-save',
          platform: 'skipthegames',
          modelId: '99',
          scheduledCity: 'York',
          model: 'Mia',
          city: 'York',
          number: 1,
          savedId: 902,
          title: '😈😈Original Mia in York !!😈😈',
          previousIds: [],
        },
      ],
    },
  })

  const reused = await ensureTemplateWithDedup(
    { date: '2026-12-17', modelId: '42', modelName: 'Tania', scheduledCity: 'Carlisle', number: 1 },
    { createTemplate: async () => { throw new Error('Should not create duplicate') } },
  )
  assert.equal(reused.reused, true)
  assert.equal(reused.save.savedId, 901)
  assert.equal(reused.save.title, 'Super Sexy Tania in Carlisle !!')

  const reusedAccount = await ensureTemplateWithDedup(
    { date: '2026-12-17', modelId: '42', modelName: 'Tania', scheduledCity: 'Carlisle', number: 2 },
    {
      accountMatchCity: 'Harrisburg',
      loadAccountTemplates: async () => [
        { id: 903, title: '🔥 🔞\uFE0F Hot & Naughty Tania in Harrisburg !! 🔥', createdOn: '2026-12-17' },
      ],
      createTemplate: async () => { throw new Error('Should not create duplicate') },
    },
  )
  assert.equal(reusedAccount.reused, true)
  assert.equal(reusedAccount.save.savedId, 903)
  assert.equal(reusedAccount.save.title, '🔥 Hot & Naughty Tania in Harrisburg !! 🔥')

  const allEntries = store.get(TEMPLATE_SAVES_STORAGE_KEY).entries
  assert.equal(allEntries.find(entry => entry.key === 'unrelated-save').title, '😈😈Original Mia in York !!😈😈')
})
