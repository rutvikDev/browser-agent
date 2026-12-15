import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'

// Opt-in test against the installed native host and live gateway.
const demo = spawn(process.execPath, ['demo/server.mjs'], { env: { ...process.env, DEMO_PORT: '0' } })
const root = await mkdtemp(join(tmpdir(), 'casting-login-'))
let browser
try {
  const [line] = await once(demo.stdout, 'data')
  const base = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)[0]
  const url = base + '/account/casting-profile'
  const extension = resolve('dist')
  browser = await chromium.launchPersistentContext(join(root, 'browser'), { channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension] })
  const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker')
  await worker.evaluate(() => chrome.storage.local.set({ aiProvider: 'local' }))
  const popup = browser.pages()[0]
  await popup.goto(worker.url().replace('background.js', 'popup.html'))
  const settings = await browser.newPage()
  await settings.goto('chrome://extensions')
  await settings.evaluate(id => chrome.developerPrivate.addHostPermission(id, 'http://127.0.0.1/*'), new URL(worker.url()).hostname)
  await settings.close()
  popup.setDefaultTimeout(210000)
  async function run(profile) {
    await popup.getByLabel('Message', { exact: true }).fill('Upload ' + profile + ' to ' + url)
    await popup.getByRole('button', { name: 'Send', exact: true }).click()
    const reply = popup.locator('.chat-message.assistant').first()
    await reply.waitFor({ timeout: 390000 })
    const run = popup.getByRole('button', { name: 'Run workflow', exact: true })
    assert.equal(await run.count(), 1, await reply.innerText())
    await run.click()
  }
  async function login(page, name, password) {
    await page.getByLabel('Username').fill(name)
    await page.getByLabel('Password').fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  }
  async function submitted(profile) {
    const row = popup.getByRole('article', { name: profile })
    await row.locator('.badge').filter({ hasText: /^(Submitted|Needs review|Failed|Stopped)$/ }).waitFor()
    assert.equal(await row.getByText('Submitted', { exact: true }).count(), 1, await row.innerText())
  }
  await run('Zoya Mirza')
  const signInNotice = popup.getByText('Sign-in required. Add this website’s login in Website Master, or enter it below. Then resume the workflow.', { exact: true })
  await signInNotice.waitFor()
  await popup.getByRole('button', { name: 'Open sign-in page', exact: true }).click()
  const loginPage = browser.pages().find(page => page.url() === base + '/account/login')
  assert.ok(loginPage)
  await login(loginPage, 'demo-alex', 'wrong')
  await loginPage.getByRole('alert').getByText('Invalid demo username or password.').waitFor()
  await login(loginPage, 'demo-alex', 'alex-demo')
  await loginPage.waitForURL(url)
  await popup.getByRole('button', { name: 'Resume workflow' }).click()
  await signInNotice.waitFor({ state: 'hidden' })
  await submitted('Zoya Mirza')
  await loginPage.reload()
  await loginPage.locator('#recent-profiles h3').getByText('Zoya Mirza', { exact: true }).waitFor()
  assert.equal(await loginPage.locator('#recent-profiles img').count(), 3)
  await loginPage.getByRole('button', { name: 'Sign out' }).click()
  await login(loginPage, 'demo-sam', 'sam-demo')
  await loginPage.getByText('No profiles have been submitted on this form yet.').waitFor()
  await popup.getByRole('button', { name: 'New chat', exact: true }).click()
  await popup.getByText('What would you like to do?', { exact: true }).waitFor()
  await run('Rohan Bedi')
  await submitted('Rohan Bedi')
  await loginPage.reload()
  await loginPage.locator('#recent-profiles h3').getByText('Rohan Bedi', { exact: true }).waitFor()
  assert.equal(await loginPage.locator('#recent-profiles img').count(), 3)
  assert.equal(await loginPage.locator('#recent-profiles h3').count(), 1)
  console.log('Direct form URL, failed login, sign-in and retry, and two account-specific uploads passed.')
} finally {
  await browser?.close()
  demo.kill()
  await rm(root, { recursive: true, force: true })
}
