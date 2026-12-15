import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

// Opt-in integration test against the installed native host and live gateway.
// Hold the real port open past the old 26-second timeout, then forward a draft request.
const extension = resolve('dist')
const context = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true,
  args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension] })
try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
  await worker.evaluate(() => chrome.storage.local.set({ aiProvider: 'local' }))
  const popupUrl = worker.url().replace('background.js', 'popup.html')
  await worker.evaluate(() => {
    const connect = chrome.runtime.connectNative.bind(chrome.runtime)
    chrome.runtime.connectNative = name => {
      const port = connect(name)
      const send = port.postMessage.bind(port)
      port.postMessage = message => {
        const input = JSON.parse(message.messages[1].content)
        if (input.titleContext) send(message)
        else setTimeout(() => send(message), 35000)
      }
      return port
    }
  })
  let popup = await context.newPage()
  await popup.goto(popupUrl)
  await popup.getByLabel('Message', { exact: true }).fill('Prepare a draft using Dev Narayanan on Casting Profile. Fill for review.')
  const started = Date.now()
  await popup.getByRole('button', { name: 'Send', exact: true }).click()
  await popup.locator('.chat-message.user').waitFor()
  await popup.close()
  await new Promise(resolve => setTimeout(resolve, 37000))
  popup = await context.newPage()
  await popup.goto(popupUrl)
  const reply = popup.locator('.chat-message.assistant').last()
  await reply.waitFor({ timeout: 185000 })
  const plan = popup.locator('.chat-plan')
  assert.equal(await plan.count(), 1, await reply.innerText())
  assert.match(await plan.innerText(), /Dev Narayanan · Fill for review/)
  assert.ok(Date.now() - started >= 35000)
  await popup.getByRole('button', { name: 'Chat history', exact: true }).click()
  const title = popup.locator('.conversation-row.current button').first()
  await title.filter({ hasText: /cast|dev|narayanan|draft/i }).waitFor({ timeout: 95000 })
  const generated = await title.innerText()
  assert.ok(generated.length <= 45)
  assert.doesNotMatch(generated, /https?:|www\./i)
  const persisted = await popup.evaluate(async () => (await chrome.storage.local.get('assistantConversation')).assistantConversation.title)
  assert.equal(persisted, generated)
  console.log(`Live FreeLLMAPI produced the draft after a 35-second connector delay and saved the title “${generated}”.`)
} finally {
  await context.close()
}
