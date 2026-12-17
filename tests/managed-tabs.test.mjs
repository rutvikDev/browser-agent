import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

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
  closeManagedTab,
  closeManagedTabs,
  getManagedTabIds,
  isTabManaged,
  registerManagedTab,
  unregisterManagedTab,
} = await import(new URL('../src/assistant/managedTabs.ts', import.meta.url).href)

const {
  openScheduleBatchForTemplate,
  scanAllTemplates,
  scheduleSavedTemplate,
} = await import(new URL('../src/assistant/skipTheGamesSchedule.ts', import.meta.url).href)

hooks.deregister()

function installMockChrome({ failRemoveTabIds = new Set() } = {}) {
  let nextTabId = 100
  const tabs = new Map()
  const removedTabIds = []
  const onRemovedListeners = new Set()
  const localStore = new Map()

  const addTab = (tab) => {
    tabs.set(tab.id, { ...tab })
    return { ...tab }
  }

  globalThis.chrome = {
    tabs: {
      async create({ url, active = false }) {
        const id = ++nextTabId
        return addTab({ id, url, active, status: 'complete' })
      },
      async get(tabId) {
        const tab = tabs.get(tabId)
        if (!tab) throw new Error(`No tab with id: ${tabId}`)
        return { ...tab }
      },
      async update(tabId, patch) {
        const tab = tabs.get(tabId)
        if (!tab) throw new Error(`No tab with id: ${tabId}`)
        Object.assign(tab, patch)
        return { ...tab }
      },
      async remove(tabId) {
        if (failRemoveTabIds.has(tabId)) {
          throw new Error('Tabs cannot be edited right now')
        }
        if (!tabs.has(tabId)) throw new Error(`No tab with id: ${tabId}`)
        tabs.delete(tabId)
        removedTabIds.push(tabId)
        for (const listener of onRemovedListeners) {
          listener(tabId)
        }
      },
      onRemoved: {
        addListener: fn => onRemovedListeners.add(fn),
        removeListener: fn => onRemovedListeners.delete(fn),
      },
    },
    storage: {
      local: {
        async get(keys) {
          const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys ?? {})
          const out = {}
          for (const key of list) {
            if (localStore.has(key)) out[key] = structuredClone(localStore.get(key))
          }
          return out
        },
        async set(values) {
          for (const [key, value] of Object.entries(values)) {
            localStore.set(key, structuredClone(value))
          }
        },
      },
    },
    permissions: {
      async contains() {
        return true
      },
    },
    runtime: { id: 'managed-tabs-test', getPlatformInfo: async () => ({}) },
  }

  return {
    tabs,
    removedTabIds,
    addManualTab(id, url = 'https://example.com', active = true) {
      return addTab({ id, url, active, status: 'complete' })
    },
    triggerManualClose(tabId) {
      tabs.delete(tabId)
      for (const listener of onRemovedListeners) {
        listener(tabId)
      }
    },
  }
}

test('closes only extension-managed tabs and never touches user-created or unrelated-origin tabs', async () => {
  const env = installMockChrome()
  const userTab = env.addManualTab(1, 'https://mail.google.com', true)
  const unrelatedOriginTab = env.addManualTab(2, 'https://other-site.example/page', false)
  const managedTab = await chrome.tabs.create({ url: 'https://skipthegames.com/account/create_your_post?new=true', active: false })

  registerManagedTab('op-1', managedTab.id, { origin: 'https://skipthegames.com' })
  // Even if someone tried to pass an unrelated-origin tab to closeManagedTab, origin guard blocks it
  registerManagedTab('op-1', unrelatedOriginTab.id, { origin: 'https://skipthegames.com' })

  const result = await closeManagedTabs('op-1')
  assert.deepEqual(result.closed, [managedTab.id])
  assert.deepEqual(result.skipped, [{ tabId: unrelatedOriginTab.id, reason: 'origin-mismatch' }])
  assert.equal(env.tabs.has(userTab.id), true)
  assert.equal(env.tabs.has(unrelatedOriginTab.id), true)
  assert.equal(env.tabs.has(managedTab.id), false)
})

test('concurrent executions cannot close each other’s tabs or shared tabs still in use', async () => {
  const env = installMockChrome()
  const tabA = await chrome.tabs.create({ url: 'https://skipthegames.com/a', active: false })
  const tabB = await chrome.tabs.create({ url: 'https://skipthegames.com/b', active: false })
  const sharedTab = await chrome.tabs.create({ url: 'https://skipthegames.com/shared', active: false })

  registerManagedTab('exec-A', tabA.id, { origin: 'https://skipthegames.com' })
  registerManagedTab('exec-A', sharedTab.id, { origin: 'https://skipthegames.com' })
  registerManagedTab('exec-B', tabB.id, { origin: 'https://skipthegames.com' })
  registerManagedTab('exec-B', sharedTab.id, { origin: 'https://skipthegames.com' })

  // exec-A finishes while exec-B is still active: tabA closes, sharedTab & tabB stay open
  const resA = await closeManagedTabs('exec-A')
  assert.deepEqual(resA.closed, [tabA.id])
  assert.deepEqual(resA.skipped, [{ tabId: sharedTab.id, reason: 'in-use' }])
  assert.equal(env.tabs.has(sharedTab.id), true)
  assert.equal(env.tabs.has(tabB.id), true)

  // exec-B finishes: now both tabB and sharedTab close
  const resB = await closeManagedTabs('exec-B')
  assert.deepEqual(resB.closed.sort((a, b) => a - b), [tabB.id, sharedTab.id].sort((a, b) => a - b))
  assert.equal(env.tabs.has(sharedTab.id), false)
  assert.equal(env.tabs.has(tabB.id), false)
})

test('cancellation cleans up only the cancelled execution’s tabs and preserves active tasks and active user tabs', async () => {
  const env = installMockChrome()
  const cancelledTab = await chrome.tabs.create({ url: 'https://example.org/form', active: false })
  const activeTab = await chrome.tabs.create({ url: 'https://example.org/active', active: true })
  const otherTaskTab = await chrome.tabs.create({ url: 'https://example.org/other', active: false })

  registerManagedTab('cancelled-op', cancelledTab.id, { origin: 'https://example.org', preserveIfActive: true })
  registerManagedTab('cancelled-op', activeTab.id, { origin: 'https://example.org', preserveIfActive: true })
  registerManagedTab('other-op', otherTaskTab.id, { origin: 'https://example.org', preserveIfActive: true })

  const res = await closeManagedTabs('cancelled-op')
  assert.deepEqual(res.closed, [cancelledTab.id])
  assert.deepEqual(res.skipped, [{ tabId: activeTab.id, reason: 'active' }])
  assert.equal(env.tabs.has(otherTaskTab.id), true)

  // Duplicate cleanup call is idempotent
  const duplicate = await closeManagedTabs('cancelled-op')
  assert.deepEqual(duplicate, { closed: [], skipped: [] })
  await closeManagedTabs('other-op')
})

test('handles already-closed tabs, onRemoved events, and remove errors safely', async () => {
  const env = installMockChrome({ failRemoveTabIds: new Set([102]) })
  const tab1 = await chrome.tabs.create({ url: 'https://skipthegames.com/1', active: false }) // id 101
  const tab2 = await chrome.tabs.create({ url: 'https://skipthegames.com/2', active: false }) // id 102

  registerManagedTab('op-safe', tab1.id, { origin: 'https://skipthegames.com' })
  registerManagedTab('op-safe', tab2.id, { origin: 'https://skipthegames.com' })
  assert.equal(isTabManaged(tab1.id, 'op-safe'), true)
  assert.deepEqual(getManagedTabIds('op-safe'), [tab1.id, tab2.id])

  // Simulate user manually closing tab1
  env.triggerManualClose(tab1.id)
  assert.equal(isTabManaged(tab1.id, 'op-safe'), false)

  // tab2 throws during chrome.tabs.remove; cleanup reports skipped without crashing
  const res = await closeManagedTabs('op-safe')
  assert.deepEqual(res.closed, [])
  assert.deepEqual(res.skipped, [{ tabId: tab2.id, reason: 'remove-failed' }])

  // Already-closed single tab call returns false safely
  assert.equal(await closeManagedTab('op-safe', 9999), false)
})

test('four-tab scheduled posting keeps tabs open across all 4 batches and closes all 4 only after batch completion', async () => {
  const env = installMockChrome()
  const userTab = env.addManualTab(1, 'https://example.com/user-tab', true)
  const tabsOpenDuringPipeline = []

  globalThis.chrome.scripting = {
    async executeScript(details) {
      if (details.world === 'MAIN') {
        // Every tab in the batch must still be open while the slot pipeline executes
        tabsOpenDuringPipeline.push([...env.tabs.keys()])
        const tab = env.tabs.get(details.target?.tabId)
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
      }
      return [{ result: false }]
    },
  }

  const entry = {
    id: 501,
    rowIndex: 1,
    title: '😈😈Naughty Queen Tania in Carlisle !!😈😈',
    category: 'Female escort',
    lastPosted: 'never posted',
    neverPosted: true,
    createdOn: '2026-12-17',
    scheduleUrl: 'https://skipthegames.com/account/schedule?template_id=501',
    hasScheduleControl: true,
  }

  const batch = await openScheduleBatchForTemplate(entry, {
    tabCount: 4,
    slotsPerTab: 15,
    focusFirstTab: true,
    autoPublish: true,
  })

  assert.equal(batch.tabs.length, 4)
  assert.equal(batch.totalPublished, 4)
  assert.equal(batch.closedTabs.length, 4)
  assert.equal(tabsOpenDuringPipeline.length, 4)
  // All 4 batch tabs were open during execution
  for (const tabSnapshot of tabsOpenDuringPipeline) {
    assert.ok(tabSnapshot.length >= 2)
  }
  // After batch completes, all 4 extension-managed tabs are closed and user's tab remains open
  assert.deepEqual([...env.tabs.keys()], [userTab.id])
  assert.equal(env.removedTabIds.length, 4)
})

test('sequential multi-slot scheduled posting and template scan close managed tabs only after work finishes', async () => {
  const env = installMockChrome()
  const userTab = env.addManualTab(1, 'https://example.com/user-tab', true)
  let openTabsDuringTab2 = 0
  let removedBeforeSchedule = 0

  globalThis.chrome.scripting = {
    async executeScript(details) {
      if (details.world === 'MAIN') {
        const tab = env.tabs.get(details.target?.tabId)
        if (env.removedTabIds.length > removedBeforeSchedule) {
          throw new Error('Tabs must not close prematurely before all sequential batches complete')
        }
        openTabsDuringTab2 = env.tabs.size
        if (tab) tab.url = 'https://skipthegames.com/account/schedule/published?template_id=601'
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
      }
      if (details.args) {
        const tab = env.tabs.get(details.target?.tabId)
        if (tab) tab.url = 'https://skipthegames.com/account/schedule?template_id=601'
        return [{ result: { clicked: true, href: 'https://skipthegames.com/account/schedule?template_id=601' } }]
      }
      // scanAllTemplates / pageNeedsSignIn
      return [{
        result: {
          entries: [{
            id: 601,
            rowIndex: 1,
            title: '😍😍Super Sexy Tania in Carlisle !!😍😍',
            category: 'Female escort',
            lastPosted: 'never posted',
            neverPosted: true,
            createdOn: '2026-12-17',
            hasScheduleControl: true,
          }],
        },
      }]
    },
  }

  // Scan with closeTab: true closes the newly opened all_templates tab cleanly
  const scan = await scanAllTemplates({ closeTab: true })
  assert.equal(scan.entries.length, 1)
  assert.deepEqual([...env.tabs.keys()], [userTab.id])
  removedBeforeSchedule = env.removedTabIds.length

  // Run scheduleSavedTemplate without cachedScan (forces scan + sequential 2-tab schedule without scheduleUrl)
  const scheduled = await scheduleSavedTemplate(
    { savedId: 601, title: '😍😍Super Sexy Tania in Carlisle !!😍😍', date: '2026-12-17' },
    { tabCount: 2, focusFirstTab: false, autoPublish: true },
  )

  assert.equal(scheduled.outcome.tabs.length, 2)
  assert.equal(scheduled.outcome.closedTabs.length, 2)
  assert.ok(openTabsDuringTab2 >= 3) // user tab + batch 1 tab + batch 2 tab
  assert.deepEqual([...env.tabs.keys()], [userTab.id])
  assert.equal(scheduled.state.scanTabId, undefined)
  assert.equal(scheduled.state.scheduleTabId, undefined)
})

test('failed scheduled posting cleans up managed tabs while preserving SignInRequired tabs for user sign-in', async () => {
  const env = installMockChrome()
  const userTab = env.addManualTab(1, 'https://example.com/user-tab', true)

  // Case A: Non-SignIn failure during batch execution cleans up opened tabs
  globalThis.chrome.scripting = {
    async executeScript(details) {
      if (details.world === 'MAIN') {
        throw new Error('Unexpected page failure')
      }
      return [{ result: false }]
    },
  }

  await assert.rejects(
    () => openScheduleBatchForTemplate({
      id: 701,
      rowIndex: 1,
      title: 'Tania in Carlisle',
      category: 'Female escort',
      lastPosted: 'never posted',
      neverPosted: true,
      createdOn: '2026-12-17',
      scheduleUrl: 'https://skipthegames.com/account/schedule?template_id=701',
      hasScheduleControl: true,
    }, { tabCount: 2, autoPublish: true }),
    /Unexpected page failure/,
  )
  assert.deepEqual([...env.tabs.keys()], [userTab.id])

  // Case B: SignInRequired preserves the sign-in tab so the user can sign in
  globalThis.chrome.scripting = {
    async executeScript() {
      return [{ result: true }] // pageNeedsSignIn -> true -> SignInRequired
    },
  }
  await assert.rejects(
    () => openScheduleBatchForTemplate({
      id: 702,
      rowIndex: 1,
      title: 'Tania in Carlisle',
      category: 'Female escort',
      lastPosted: 'never posted',
      neverPosted: true,
      createdOn: '2026-12-17',
      scheduleUrl: 'https://skipthegames.com/account/schedule?template_id=702',
      hasScheduleControl: true,
    }, { tabCount: 1, autoPublish: true }),
    /Sign in on the website/,
  )
  // Sign-in tab remains open alongside userTab
  assert.equal(env.tabs.size, 2)

  // Verify unregisterManagedTab keeps tabs open when intentionally handed off
  const manualDraft = await chrome.tabs.create({ url: 'https://skipthegames.com/draft', active: false })
  registerManagedTab('draft-op', manualDraft.id, { origin: 'https://skipthegames.com' })
  unregisterManagedTab('draft-op', manualDraft.id)
  const res = await closeManagedTabs('draft-op')
  assert.deepEqual(res, { closed: [], skipped: [] })
  assert.equal(env.tabs.has(manualDraft.id), true)
})
