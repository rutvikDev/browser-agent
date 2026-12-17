import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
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
  EXECUTION_STATUS_CHANNEL,
  EXECUTION_STATUS_STORAGE_KEY,
  TERMINAL_STATUS_RETENTION_MS,
  clearExecutionStatus,
  pruneExecutionStatuses,
  publishExecutionStatus,
  readExecutionStatuses,
  subscribeExecutionStatuses,
} = await import(new URL('../src/assistant/executionStatus.ts', import.meta.url).href)

const {
  openScheduleBatchForTemplate,
  scheduleSavedTemplate,
} = await import(new URL('../src/assistant/skipTheGamesSchedule.ts', import.meta.url).href)

hooks.deregister()

function installMockChrome({ rejectSendMessage = false } = {}) {
  const sessionStore = new Map()
  const localStore = new Map()
  const messageListeners = new Set()
  const storageListeners = new Set()
  const sentMessages = []
  let sessionWrites = 0

  const makeArea = (map, areaName) => ({
    async get(keys) {
      if (keys === null || keys === undefined) {
        return Object.fromEntries([...map.entries()].map(([k, v]) => [k, structuredClone(v)]))
      }
      const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys)
      const out = {}
      for (const key of list) {
        if (map.has(key)) out[key] = structuredClone(map.get(key))
      }
      return out
    },
    async set(values) {
      if (areaName === 'session') sessionWrites++
      const changes = {}
      for (const [key, value] of Object.entries(values)) {
        const oldValue = map.get(key)
        map.set(key, structuredClone(value))
        changes[key] = { oldValue, newValue: structuredClone(value) }
      }
      for (const listener of storageListeners) {
        listener(changes, areaName)
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys]
      for (const key of list) map.delete(key)
    },
    async clear() {
      map.clear()
    },
  })

  globalThis.chrome = {
    storage: {
      session: makeArea(sessionStore, 'session'),
      local: makeArea(localStore, 'local'),
      onChanged: {
        addListener: fn => storageListeners.add(fn),
        removeListener: fn => storageListeners.delete(fn),
      },
    },
    runtime: {
      id: 'execution-status-test',
      getPlatformInfo: async () => ({}),
      sendMessage(message) {
        sentMessages.push(structuredClone(message))
        if (rejectSendMessage) {
          return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'))
        }
        for (const listener of messageListeners) {
          listener(structuredClone(message))
        }
        return Promise.resolve()
      },
      onMessage: {
        addListener: fn => messageListeners.add(fn),
        removeListener: fn => messageListeners.delete(fn),
      },
    },
    permissions: {
      async contains() {
        return true
      },
    },
  }

  return {
    sessionStore,
    localStore,
    sentMessages,
    getSessionWrites: () => sessionWrites,
  }
}

test('publishes real-time status messages, deduplicates identical updates, and handles disconnected UI safely', async () => {
  const env = installMockChrome({ rejectSendMessage: true })

  const entry1 = await publishExecutionStatus({
    operationId: 'tpl-1',
    workflow: 'Preparing Template 1',
    message: 'Starting template preparation...',
    phase: 'running',
  })
  assert.equal(entry1.workflow, 'Preparing Template 1')
  assert.equal(entry1.message, 'Starting template preparation...')
  assert.equal(env.sentMessages.length, 1)
  assert.equal(env.getSessionWrites(), 1)

  // Identical repeat does not emit extra message or storage write
  await publishExecutionStatus({
    operationId: 'tpl-1',
    workflow: 'Preparing Template 1',
    message: 'Starting template preparation...',
    phase: 'running',
  })
  assert.equal(env.sentMessages.length, 1)
  assert.equal(env.getSessionWrites(), 1)

  // Stage transition updates message and storage
  await publishExecutionStatus({
    operationId: 'tpl-1',
    workflow: 'Preparing Template 1',
    message: 'Uploading selected photos...',
    phase: 'running',
  })
  assert.equal(env.sentMessages.length, 2)
  assert.equal(env.getSessionWrites(), 2)
  const stored = env.sessionStore.get(EXECUTION_STATUS_STORAGE_KEY)
  assert.equal(stored.length, 1)
  assert.equal(stored[0].message, 'Uploading selected photos...')

  await clearExecutionStatus('tpl-1')
})

test('supports concurrent background operations without overwriting each other', async () => {
  installMockChrome()

  await Promise.all([
    publishExecutionStatus({
      operationId: 'concurrent-1',
      workflow: 'Preparing Template 1',
      message: 'Uploading selected photos...',
      phase: 'running',
    }),
    publishExecutionStatus({
      operationId: 'concurrent-2',
      workflow: 'Preparing Template 2',
      message: 'Generating posting title...',
      phase: 'running',
    }),
    publishExecutionStatus({
      operationId: 'concurrent-sched',
      workflow: 'Scheduled Posting',
      message: 'Submitting the post...',
      phase: 'running',
    }),
  ])

  const all = await readExecutionStatuses()
  const byId = new Map(all.map(item => [item.operationId, item]))
  assert.equal(byId.get('concurrent-1')?.message, 'Uploading selected photos...')
  assert.equal(byId.get('concurrent-2')?.message, 'Generating posting title...')
  assert.equal(byId.get('concurrent-sched')?.message, 'Submitting the post...')

  await clearExecutionStatus('concurrent-1')
  await clearExecutionStatus('concurrent-2')
  await clearExecutionStatus('concurrent-sched')
})

test('recovers running status on dashboard refresh and subscribes to live updates', async () => {
  const env = installMockChrome()
  await publishExecutionStatus({
    operationId: 'recover-op',
    workflow: 'Scheduled Posting',
    message: 'Checking scheduled slots...',
    phase: 'running',
    updatedAt: 1000,
  })

  // Simulate dashboard mount / refresh subscribing after initial publish
  const snapshots = []
  const unsubscribe = subscribeExecutionStatuses(entries => {
    snapshots.push(entries.map(item => ({ ...item })))
  })

  // Wait a microtask for initial readExecutionStatuses()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(snapshots.length >= 1)
  assert.equal(snapshots.at(-1).find(item => item.operationId === 'recover-op')?.message, 'Checking scheduled slots...')

  // Live update arrives via chrome.runtime.sendMessage
  await publishExecutionStatus({
    operationId: 'recover-op',
    workflow: 'Scheduled Posting',
    message: 'Scheduled posting completed.',
    phase: 'completed',
    updatedAt: Date.now(),
  })
  await new Promise(resolve => setTimeout(resolve, 10))
  const latest = snapshots.at(-1).find(item => item.operationId === 'recover-op')
  assert.equal(latest?.phase, 'completed')
  assert.equal(latest?.message, 'Scheduled posting completed.')

  // Verify no progress bar / percentage characters in any status update
  for (const msg of env.sentMessages) {
    if (msg.channel === EXECUTION_STATUS_CHANNEL && msg.entry) {
      assert.doesNotMatch(msg.entry.message, /%/)
    }
  }

  unsubscribe()
  await clearExecutionStatus('recover-op')
})

test('prunes expired terminal statuses while keeping active running statuses', () => {
  const now = 100_000
  const pruned = pruneExecutionStatuses([
    { operationId: 'a', workflow: 'Preparing Template 1', message: 'Saving template...', phase: 'running', updatedAt: now - 60_000 },
    { operationId: 'b', workflow: 'Preparing Template 2', message: 'Template preparation completed.', phase: 'completed', updatedAt: now - 2_000 },
    { operationId: 'c', workflow: 'Scheduled Posting', message: 'Operation cancelled.', phase: 'cancelled', updatedAt: now - TERMINAL_STATUS_RETENTION_MS - 100 },
  ], now)

  assert.deepEqual(pruned.map(item => item.operationId), ['a', 'b'])
})

test('scheduled posting and sequential four-tab batches emit text-only stage messages without percentages', async () => {
  installMockChrome()
  const createdTabs = []
  globalThis.chrome.tabs = {
    async create({ url }) {
      const id = 200 + createdTabs.length
      const tab = { id, url, status: 'complete' }
      createdTabs.push(tab)
      return { ...tab }
    },
    async get(tabId) {
      const tab = createdTabs.find(t => t.id === tabId)
      return tab ? { ...tab } : { id: tabId, url: 'https://skipthegames.com/account/all_templates', status: 'complete' }
    },
    async update(tabId, patch) {
      const tab = createdTabs.find(t => t.id === tabId)
      if (tab) Object.assign(tab, patch)
      return { id: tabId, ...patch }
    },
  }
  globalThis.chrome.scripting = {
    async executeScript(details) {
      if (details.world === 'MAIN') {
        const tab = createdTabs.find(t => t.id === details.target?.tabId)
        if (tab) tab.url = 'https://skipthegames.com/account/schedule/published?template_id=777'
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
        const tab = createdTabs.find(t => t.id === details.target?.tabId)
        if (tab) tab.url = 'https://skipthegames.com/account/schedule?template_id=777'
        return [{ result: { clicked: true, href: 'https://skipthegames.com/account/schedule?template_id=777' } }]
      }
      return [{ result: false }]
    },
  }

  const entry = {
    id: 777,
    rowIndex: 1,
    title: '😈😈Naughty Queen Tania in Carlisle !!😈😈',
    category: 'Female escort',
    lastPosted: 'never posted',
    neverPosted: true,
    createdOn: '2026-12-17',
    hasScheduleControl: true,
  }

  const statuses = []
  const batch = await openScheduleBatchForTemplate(entry, {
    tabCount: 2,
    slotsPerTab: 15,
    focusFirstTab: false,
    autoPublish: true,
    onStatus: msg => statuses.push(msg),
  })

  assert.equal(batch.totalPublished, 2)
  assert.ok(statuses.includes('Initializing scheduled posting...'))
  assert.ok(statuses.includes('Opening the required browser tab...'))
  assert.ok(statuses.includes('Navigating to the target website...'))
  assert.ok(statuses.includes('Checking login status...'))
  assert.ok(statuses.includes('Loading saved template...'))
  assert.ok(statuses.includes('Preparing posting information...'))
  assert.ok(statuses.includes('Submitting the post...'))
  assert.ok(statuses.includes('Verifying posting status...'))
  assert.ok(statuses.includes('Moving to the next scheduled slot...'))
  for (const msg of statuses) {
    assert.doesNotMatch(msg, /%|\d+\/\d+/)
  }

  const schedStatuses = []
  await scheduleSavedTemplate(
    { savedId: 777, title: entry.title, date: '2026-12-17' },
    {
      cachedScan: { tabId: 1, scannedAt: '2026-12-17T08:00:00Z', entries: [entry] },
      tabCount: 2,
      focusFirstTab: false,
      autoPublish: true,
      onStatus: msg => schedStatuses.push(msg),
    },
  )
  assert.ok(schedStatuses.includes('Initializing scheduled posting...'))
  assert.ok(schedStatuses.includes('Checking scheduled slots...'))
  assert.ok(schedStatuses.includes('Loading saved template...'))
})

test('ExecutionStatusBar UI is text-only with no progress bars, percentages, or numeric progress indicators', async () => {
  const barSource = await readFile(new URL('../src/assistant/ExecutionStatusBar.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(barSource, /<progress|role=["']progressbar["']|%/i)
  assert.doesNotMatch(barSource, /strokeDasharray|stroke-dasharray/i)
})

test('live progress messages are deduplicated in storage subscriptions and appear only in the Progress status bar, not schedule rows', async () => {
  installMockChrome()
  let notifications = 0
  const unsubscribe = subscribeExecutionStatuses(() => {
    notifications++
  })
  await new Promise(resolve => setTimeout(resolve, 15))
  const baseline = notifications

  await publishExecutionStatus({
    operationId: 'prep:1',
    workflow: 'Preparing Template 1',
    message: 'Uploading selected photos...',
    phase: 'running',
  })
  const afterFirst = notifications
  assert.ok(afterFirst > baseline)

  // Publishing an identical status must not trigger duplicate UI notifications.
  await publishExecutionStatus({
    operationId: 'prep:1',
    workflow: 'Preparing Template 1',
    message: 'Uploading selected photos...',
    phase: 'running',
  })
  assert.equal(notifications, afterFirst)
  unsubscribe()

  const schedulerSource = await readFile(new URL('../src/assistant/Scheduler.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(schedulerSource, /jobStages/)
  assert.doesNotMatch(schedulerSource, /rowPreparing && !run\.error && !run\.pendingSave/)
  assert.match(schedulerSource, /pairError \? 'Blocked'/)

  const mainSource = await readFile(new URL('../src/main.tsx', import.meta.url), 'utf8')
  const chatSource = await readFile(new URL('../src/assistant/Chat.tsx', import.meta.url), 'utf8')
  assert.match(mainSource, /showStatusBar=\{section === ['"]AI Assistant['"]\}/)
  assert.match(chatSource, /showStatusBar && <ExecutionStatusBar/)
})
