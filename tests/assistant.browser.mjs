import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'

// Real browser actions and local HTTP submissions; only OpenRouter's answers are fixtures.
const posts = []
const castingPosts = []
const batchProfiles = ['Rohan Bedi', 'Zoya Mirza', 'Dev Narayanan', 'Tara Noronha']
const classifiedUrl = 'http://localhost:9003/post-classified-ad.html'
const classifiedPrompt = 'open localhost:9003/post-classified-ad.html and upload Rohan Bedi, Zoya Mirza , Dev Narayanan , Tara Noronha.'
const mode = { value: 'publish', emptyAnswers: 0, invalidPlans: 1, invalidMappings: 1 }
const drafts = []
let replyToModel
let catalogRetries = 0
let legacyTitleAttempts = 0
let unrelatedQuestionAttempts = 0
const server = createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/casting-receipt') {
    const form = await new Response(req, { headers: { 'content-type': req.headers['content-type'] } }).formData()
    const files = await Promise.all(['closeup_file','medium_file','standing_file'].map(async name => {
      const file = form.get(name)
      return { name: file.name, bytes: Buffer.from(await file.arrayBuffer()) }
    }))
    castingPosts.push({ name: form.get('contact'), skills: form.get('performance'), files })
    res.writeHead(200).end('ok')
    return
  }
  if (['/casting-form', '/casting-missing'].includes(req.url)) {
    res.setHeader('Content-Type','text/html')
    const page = await readFile(resolve('demo/forms/casting-profile.html'), 'utf8')
    res.end(page.replace('<body>', '<body><form action="/sign-out"><button>Sign out</button></form>'))
    return
  }
  if (req.url === '/form.js') {
    res.setHeader('Content-Type','text/javascript')
    res.end('document.querySelector("form[data-profile-demo]").onsubmit=async event=>{ event.preventDefault(); const response=await fetch("/casting-receipt",{method:"POST",body:new FormData(event.target)}); if(response.ok) document.querySelector("#result").textContent="Profile submitted successfully."; }')
    return
  }
  if (req.url === '/profile.css') {
    res.setHeader('Content-Type','text/css')
    res.end(await readFile(resolve('demo/forms/profile.css')))
    return
  }
  if (req.url === '/router' && req.method === 'POST') {
    assert.ok(!req.headers.authorization)
    const request = await new Response(req).json()
    const reply = replyToModel(request)
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(reply))
    return
  }
  if (req.method === 'POST' && req.url === '/publish') {
    const payload = await new Response(req, { headers: { 'content-type': req.headers['content-type'] } }).formData()
    posts.push({ author: payload.get('author'), body: payload.get('body'), email: payload.get('email'), photos: payload.getAll('photos').map(f => f.name) })
    res.writeHead(200).end('ok')
    return
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  if (req.url === '/about') return res.end('<h1>Workshop information</h1><p>Workshop check-in closes at 18:40 UTC.</p>')
  if (req.url === '/start') return res.end('<a href="/editor">Create a post</a>')
  const contact = req.url === '/missing' ? '<label>Booking email<input type="email" name="email" required></label>' : ''
  res.end('<main><form>' + contact + '<label>Screen credit<input name="author" required></label><div contenteditable="true" role="textbox" aria-label="Dispatch copy"></div><label>Portfolio stills<input type="file" name="photos" multiple accept="image/*" required></label><button type="button">Next</button></form></main>' +
    `<script>
    document.querySelector("button").onclick = () => {
      const data = new FormData(document.querySelector("form"))
      data.set("body", document.querySelector("[contenteditable]").textContent)
      const main = document.querySelector("main")
      const capture = location.pathname.startsWith("/captured")
      main.innerHTML = "<h1>Review</h1><form><button>Publish</button></form>"
      if (capture) main.insertAdjacentHTML("beforeend",
        '<div id="resultBox" hidden><h3>Profile Payload Captured (Test Submission)</h3></div>' +
        '<section aria-label="Last Uploaded Profiles"><article><h3>Previous listing</h3></article></section>')
      document.querySelector("form").onsubmit = async e => {
        e.preventDefault()
        await fetch("/publish", { method: "POST", body: data })
        if (capture) {
          document.getElementById("resultBox").hidden = false
          window.addEventListener("listing-saved", () => {
            const entry = document.createElement("article")
            const heading = document.createElement("h3")
            heading.textContent = data.get("author")
            entry.append(heading)
            document.querySelector("section").prepend(entry)
          }, { once: true })
        } else if (location.pathname !== "/uncertain") {
          main.innerHTML = "<p role=status>Post published successfully.</p>"
        }
      }
    }
    </script>`)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:' + server.address().port
const root = await mkdtemp(join(tmpdir(), 'assistant-browser-'))
let context
try {
  const extension = join(root, 'extension')
  await cp(resolve('dist'), extension, { recursive: true })
  const manifestPath = join(extension, 'manifest.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  assert.equal(manifest.action.default_popup, 'popup.html')
  manifest.host_permissions = ['http://127.0.0.1/*', 'https://openrouter.ai/*']
  await writeFile(manifestPath, JSON.stringify(manifest))
  // Route only the provider request from this isolated service worker to a local fixture.
  const workerPath = join(extension, manifest.background.service_worker)
  const original = await readFile(workerPath, 'utf8')
  await writeFile(workerPath, 'const realFetch = self.fetch.bind(self); self.fetch = (url, init) => url === "https://openrouter.ai/api/v1/chat/completions" ? realFetch(' + JSON.stringify(base + '/router') + ', { ...init, headers: {"Content-Type":"application/json"} }) : realFetch(url, init);\n' + original)
  context = await chromium.launchPersistentContext(join(root, 'profile'), { channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension] })
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
  const popupUrl = await worker.evaluate(() => chrome.action.getPopup({}))
  const tabsBefore = await worker.evaluate(async () => (await chrome.tabs.query({})).map(t => t.id))
  await worker.evaluate(() => chrome.action.openPopup())
  assert.deepEqual(await worker.evaluate(async () => (await chrome.tabs.query({})).map(t => t.id)), tabsBefore)
  assert.ok((await worker.evaluate(() => chrome.runtime.getContexts({ contextTypes: ['POPUP'] }))).some(c => c.documentUrl === popupUrl))
  const cdp = await context.newCDPSession(context.pages()[0])
  const { targetInfos } = await cdp.send('Target.getTargets')
  const popup = targetInfos.find(target => target.url === popupUrl)
  assert.ok(popup)
  await cdp.send('Target.closeTarget', { targetId: popup.targetId })
  // Load the same popup document as a controllable surface for lifecycle and form tests.
  let app = await context.newPage()
  await app.goto(popupUrl)
  app.setDefaultTimeout(10000)
  replyToModel = request => {
    assert.equal(request.model, 'openrouter/free')
    const input = JSON.parse(request.messages[1].content)
    if (input.titleContext) {
      assert.ok(input.titleContext.every(message => !message.content.includes('://')))
      const legacy = input.titleContext.some(message => message.content.includes('selenium.dev'))
      const title = legacy ? (++legacyTitleAttempts === 1 ? 'https://www.selenium.dev/web-form.html' : 'Selenium profile form') : 'Website preview'
      return { choices: [{ message: { content: JSON.stringify({ title }) } }] }
    }
    if (typeof input.draft === 'string') {
      const index = input.candidates.findIndex(candidate => candidate.includes('Arjun Khanna'))
      return { choices: [{ message: { content: JSON.stringify({ index }) } }] }
    }
    if (input.profiles?.some(profile => Array.isArray(profile.fields))) {
      const latest = input.messages.filter(message => message.role === 'user').at(-1).content.toLowerCase()
      const zoya = input.profiles.find(profile => profile.name === 'Zoya Mirza')
      const tara = input.profiles.find(profile => profile.name === 'Tara Noronha')
      let answer
      if (latest === 'how many have we registered in website master?') {
        assert.equal(input.catalogTopic, 'websites')
        assert.ok(input.savedWebsites.some(site => site.name === 'Disabled test site' && !site.enabled))
        answer = { catalog: { collection: 'profiles', action: 'count' } }
      }
      else if (/how many/.test(latest)) answer = { catalog: { collection: 'profiles', action: 'count' } }
      else if (latest === 'name of that profiles' && catalogRetries++ === 0) answer = { reply: 'Invalid workflow', jobs: [{ profileId: 'bogus' }] }
      else if (latest === 'let’s get arjun’s details onto this page') answer = { workflow: true }
      else if (/names?|profiles/.test(latest) && !/where|age|skill/.test(latest)) answer = { catalog: { collection: 'profiles', action: 'list' } }
      else if (/age of zoya/.test(latest)) answer = { reply: `Zoya Mirza is ${zoya.fields.find(field => field.label === 'Age').value} years old.` }
      else if (/where is she based/.test(latest)) answer = { reply: zoya.fields.find(field => field.label === 'Location').value }
      else if (/performance skill/.test(latest)) answer = { reply: tara.fields.find(field => field.label === 'Special Skills').value }
      else if (input.page) {
        assert.match(input.page.text, /check-in closes at 18:40 UTC/)
        answer = { reply: 'Workshop check-in closes at 18:40 UTC.' }
      } else {
        const site = input.sites.find(site => site.url === base + '/about')
        assert.ok(site, `Unexpected information request: ${latest}`)
        answer = { readSite: site.site }
      }
      return { choices: [{ message: { content: JSON.stringify(answer) } }] }
    }
    let answer
    if (input.sites) {
      if (mode.invalidPlans > 0) {
        mode.invalidPlans--
        return { choices: [{ message: { content: '{"status":"ok"}' } }] }
      }
      const targets = input.sites.filter(site => site.url.startsWith(base))
      if (input.messages.at(-1).content === classifiedPrompt) {
        if (input.requestedPairs) {
          assert.deepEqual(input.requestedPairs.map(pair => input.profiles.find(profile => profile.id === pair.profileId).name), batchProfiles)
          assert.ok(input.requestedPairs.every(pair => pair.submit && input.sites[pair.site].url === classifiedUrl))
        }
        return { choices: [{ message: { content: JSON.stringify({ reply: 'Select a task from the given options or search the related site.', jobs: [] }) } }] }
      }
      if (input.messages.at(-1).content === 'let’s get arjun’s details onto ' + base + '/about') {
        assert.equal(input.sites[input.currentSite].url, base + '/about')
        assert.deepEqual(input.resolvedSite, { site: input.currentSite, url: base + '/about' })
        const profileId = input.profiles.find(profile => profile.name === 'Arjun Khanna').id
        return { choices: [{ message: { content: JSON.stringify({
          reply: 'Review the workflow.', jobs: [{ profileId, site: input.currentSite, submit: true, instructions: '' }],
        }) } }] }
      }
      if (input.requestedPairs) return { choices: [{ message: { content: JSON.stringify({
        reply: 'Review the workflow.', jobs: input.requestedPairs.map(pair => ({ ...pair, instructions: '' })),
      }) } }] }
      if (['casting','missing-image'].includes(mode.value)) {
        const names = mode.value === 'casting' ? ['Kavya Menon','Rohan Bedi'] : ['Kavya Menon']
        const site = targets.find(s => s.url === base + (mode.value === 'casting' ? '/casting-form' : '/casting-missing')).site
        answer = { reply: 'Use the saved profiles.', jobs: names.map(name => ({ profileId: input.profiles.find(p => p.name === name).id, site, submit: true, instructions: '' })) }
        return { choices: [{ message: { content: JSON.stringify(answer) } }] }
      }
      if (mode.value === 'open') return { choices: [{ message: { content: JSON.stringify({ reply: 'Open the website when ready.', jobs: [], openSites: [targets.find(site => site.url === base + '/preview').site] }) } }] }
      const wanted = mode.value === 'publish' ? ['/start', '/second'] : [mode.value === 'followup' ? '/missing' : '/' + mode.value]
      const names = mode.value.startsWith('pair') ? ['Arjun Khanna', 'Dev Narayanan'] : ['Anika Rao']
      answer = { reply: 'Prepared your requested workflow.', jobs: wanted.flatMap(path => names.map(name => ({
        profileId: input.profiles.find(p => p.name === name).id, site: targets.find(site => site.url === base + path).site,
        submit: mode.value !== 'draft', instructions: 'Write a short introduction and include all profile photos.',
        details: mode.value === 'followup' ? [{ label: 'Booking email', value: 'casting@example.test' }] : [],
      }))) }
    } else {
      assert.ok(input.fields.every(field => !('suggestedSourceId' in field) && !('suggestedImageIds' in field)))
      if (['casting', 'missing-image'].includes(mode.value)) {
        const action = input.actions.find(action => action.kind === 'submit')
        const source = { contact: 'name', years: 'age', identity: 'sex', work: 'profession', home_base: 'location', spoken: 'languages',
          performance: 'skills', introduction: 'bio', closeup_file: 'headshot', medium_file: 'portrait', standing_file: 'full-length' }
        const blockedField = mode.value === 'missing-image' ? input.fields.find(field => field.name === 'medium_file') : undefined
        const mappings = input.fields.filter(field => field.owner === action.owner && !field.filled && source[field.name] && field !== blockedField)
          .map(field => ({ field: field.key, sources: [source[field.name]] }))
        assert.equal(action.owner, 1)
        if (mode.invalidMappings > 0) {
          mode.invalidMappings--
          mappings.push({ field: -1, sources: ['name'] })
        }
        answer = { owner: 0, mappings, action: action.key,
          question: blockedField ? 'Which portrait should be uploaded?' : '', questionField: blockedField?.key ?? null }
        return { choices: [{ message: { content: JSON.stringify(answer) } }] }
      }
      if (mode.emptyAnswers > 0 && input.profile.some(source => source.value === 'Arjun Khanna')) {
        mode.emptyAnswers--
        return { choices: [{ message: { content: null } }] }
      }
      const action = input.actions[0]
      const unrelatedQuestion = mode.value === 'bare-batch' && input.profile.some(source => source.value === 'Zoya Mirza')
      if (unrelatedQuestion && unrelatedQuestionAttempts++ === 0) {
        return { choices: [{ message: { content: JSON.stringify({
          owner: action.owner, mappings: [], action: null, question: 'What is Zoya Mirza’s email address?',
        }) } }] }
      }
      const mappings = input.fields.filter(field => !field.filled && (field.type !== 'email' || mode.value === 'followup')).map(field => {
        if (field.label === 'Screen credit') return { field: field.key, sources: ['name'] }
        if (field.type === 'email') return { field: field.key, sources: [input.profile.find(source => source.label === 'Booking email').id] }
        if (field.type === 'editor') return input.task ? { field: field.key, text: 'Meet ' + input.profile.find(p => p.id === 'name').value + '.' }
          : { field: field.key, sources: ['bio'] }
        assert.equal(field.supported, true)
        for (const id of field.compatibleImageIds) {
          const image = input.availableImages.find(image => image.sourceId === id)
          assert.ok(image?.filename.endsWith('.jpg'))
          assert.equal(input.profile.find(source => source.id === id).value, image.filename)
        }
        return { field: field.key, sources: field.compatibleImageIds }
      })
      answer = { owner: action?.owner ?? 0, mappings, action: !input.submit && action?.kind === 'submit' ? null : action?.key ?? null,
        question: unrelatedQuestion ? 'What is Zoya Mirza’s email address?' : mode.value === 'missing' ? 'Which contact email should be used?' : '',
        questionField: mode.value === 'missing' ? input.fields.find(field => field.type === 'email')?.key ?? null : null }
    }
    drafts.push(answer)
    return { choices: [{ message: { content: JSON.stringify(answer) } }] }
  }
  await app.getByRole('heading', { name: 'AI Assistant' }).waitFor()
  await app.getByRole('button', { name: 'Settings', exact: true }).click()
  await app.getByLabel('AI provider').selectOption('openrouter')
  await app.getByLabel('Session API key', { exact: true }).fill('fixture-key')
  await app.getByRole('button', { name: 'Save key', exact: true }).click()
  await app.getByRole('button', { name: 'Remove key' }).waitFor()
  await worker.evaluate(() => chrome.storage.local.set({ savedAssistantChats: [{
    id: 'legacy-selenium', savedAt: '2026-01-01T00:00:00Z',
    messages: [{ role: 'user', content: 'Open https://www.selenium.dev/selenium/web/web-form.html and fill Anika Rao’s profile' }],
  }] }))
  await app.getByRole('button', { name: 'Back to chat' }).click()
  await app.getByRole('heading', { name: 'AI Assistant' }).waitFor()

  mode.value='open'
  const beforePreview = await worker.evaluate(async () => (await chrome.tabs.query({})).length)
  await app.getByLabel('Message',{exact:true}).fill('Open ' + base + '/preview')
  await app.getByLabel('Message',{exact:true}).press('Enter')
  const previewButton = app.getByRole('button',{name:'Open website',exact:true})
  await previewButton.waitFor()
  const firstMessageTime = await app.locator('.chat-message.user time').first().getAttribute('datetime')
  for (const role of ['user', 'assistant']) {
    const message = app.locator('.chat-message.' + role).last()
    const bubble = message.locator('.message-bubble')
    const metadata = message.locator('.message-meta')
    const time = metadata.locator('time')
    assert.ok(Number.isFinite(Date.parse(await time.getAttribute('datetime'))))
    assert.match(await time.innerText(), /^(?:[1-9]|1[0-2]):\d{2}\s*[ap]m$/i)
    assert.equal(await metadata.evaluate(element => getComputedStyle(element).opacity), '0')
    await bubble.hover()
    assert.equal(await metadata.evaluate(element => getComputedStyle(element).opacity), '1')
    assert.ok(await metadata.evaluate(element => {
      const bubble = element.parentElement.querySelector('.message-bubble').getBoundingClientRect()
      const footer = element.getBoundingClientRect()
      const time = element.querySelector('time').getBoundingClientRect()
      if (footer.top < bubble.bottom || footer.left < bubble.left - 1 || footer.right > bubble.right + 1) return false
      const copy = element.querySelector('.message-copy')?.getBoundingClientRect()
      return copy ? Math.abs(time.top + time.height / 2 - copy.top - copy.height / 2) <= 1 : Math.abs(footer.left - bubble.left) <= 1
    }))
    await app.mouse.move(0, 0)
    assert.equal(await metadata.evaluate(element => getComputedStyle(element).opacity), '0')
  }
  await app.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async () => {} })
  })
  const copiedMessage = app.locator('.chat-message.user').last()
  await copiedMessage.locator('.message-bubble').hover()
  await copiedMessage.getByRole('button', { name: 'Copy message', exact: true }).click()
  await copiedMessage.getByRole('button', { name: 'Message copied', exact: true }).waitFor()
  await app.mouse.move(0, 0)
  assert.equal(await copiedMessage.locator('.message-meta').evaluate(element => getComputedStyle(element).opacity), '0')
  await app.evaluate(() => { delete navigator.clipboard.writeText })
  assert.equal(await worker.evaluate(async () => (await chrome.tabs.query({})).length), beforePreview)
  const previewOpened = context.waitForEvent('page')
  await previewButton.click()
  await (await previewOpened).close()
  mode.value='publish'

  async function start(prompt) {
    await app.getByLabel('Message', {exact:true}).fill(prompt)
    await app.getByRole('button',{name:'Send',exact:true}).click()
    await app.getByRole('button',{name:'Run workflow'}).click()
    await app.locator('.job-row').first().waitFor()
    await app.getByRole('button',{name:'Run workflow'}).waitFor({state:'hidden'})
  }
  async function run(prompt) {
    await start(prompt)
    await app.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden',timeout:45000})
    return app.locator('.job-row').last().innerText()
  }
  let answer = await run('Publish Anika Rao at ' + base + '/start and ' + base + '/second')
  assert.match(answer,/Submission confirmed by the website/)
  assert.equal(posts.length,2)
  for (const post of posts) {
    assert.equal(post.author,'Anika Rao')
    assert.match(post.body,/Anika Rao/)
    assert.deepEqual(post.photos,['anika-rao-headshot.jpg','anika-rao-portrait.jpg','anika-rao-full-length.jpg'])
  }
  mode.value='draft'
  assert.match(await run('Fill a draft for Anika at ' + base + '/draft'), /Draft ready/)
  mode.value='missing'
  assert.match(await run('Submit Anika at ' + base + '/missing'), /Needs input: Booking email/)
  const partialForm = context.pages().find(page => page.url() === base + '/missing')
  assert.ok(partialForm)
  const tabsBeforeReview = context.pages().length
  await app.getByRole('article',{name:'Anika Rao'}).getByRole('button',{name:'Open website'}).click()
  await app.waitForFunction(async url => (await chrome.tabs.query({active:true,lastFocusedWindow:true}))[0]?.url === url, base + '/missing')
  assert.equal(context.pages().length, tabsBeforeReview)
  assert.equal(await partialForm.getByLabel('Screen credit').inputValue(), 'Anika Rao')
  assert.equal(await partialForm.getByLabel('Booking email').inputValue(), '')
  assert.deepEqual(await partialForm.getByLabel('Portfolio stills').evaluate(input => [...input.files].map(file => file.name)),
    ['anika-rao-headshot.jpg','anika-rao-portrait.jpg','anika-rao-full-length.jpg'])
  await partialForm.close()
  assert.equal(posts.length,2)
  mode.value='followup'
  assert.match(await run('Use casting@example.test as the contact email for that application.'), /Submission confirmed by the website/)
  assert.equal(posts.length,3)
  assert.equal(posts.at(-1).email,'casting@example.test')
  mode.value='uncertain'
  assert.match(await run('Now submit Anika at ' + base + '/uncertain'), /check whether the form was received/)
  assert.equal(posts.length,4)
  assert.equal(await app.getByRole('button',{name:'Retry profile'}).count(),0)
  const persisted = await worker.evaluate(() => chrome.storage.local.get(null))
  assert.equal(Object.values(persisted).filter(a=>a?.status==='Completed').length,3)
  assert.equal(Object.values(persisted).filter(a=>a?.receipt?.text==='Post published successfully.' && Date.parse(a.receipt.confirmedAt)).length,3)
  assert.ok(!JSON.stringify(persisted).includes('fixture-key'))
  assert.ok(drafts.some(reply=>reply.mappings?.some(m=>m.text)))
  await worker.evaluate(() => chrome.storage.local.set({ 'activity:orphan': { id: 'orphan', website: 'Local test', template: 'Anika Rao', started: new Date().toISOString(), issues: [], status: 'Running', assistantRunning: true } }))
  mode.value='pair-auto'
  mode.emptyAnswers=1
  const chatLog = app.getByRole('log', { name: 'Chat conversation' })
  await chatLog.evaluate(log => { log.scrollTop = 0 })
  await start('Submit Arjun and Dev at ' + base + '/pair-auto')
  const batchStatus = app.locator('.chat-log > .chat-working')
  await batchStatus.getByText('Still matching the saved profile to the form…', { exact: true }).waitFor()
  assert.equal(await chatLog.evaluate(log => getComputedStyle(log).scrollbarWidth), 'none')
  await app.waitForFunction(() => {
    const log = document.querySelector('.chat-log')
    return log && log.scrollHeight > log.clientHeight && log.scrollHeight - log.clientHeight - log.scrollTop <= 1
  })
  assert.equal(await app.locator('.job-row .chat-working').count(), 0)
  assert.ok(await batchStatus.evaluate(status => {
    const lastRow = status.parentElement.querySelector('.job-row:last-child')
    return lastRow && lastRow.getBoundingClientRect().bottom <= status.getBoundingClientRect().top
  }))
  await app.close()
  const deadline = Date.now() + 30000
  while (posts.length < 6 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(posts.length, 6, 'Batch should finish after closing the popup')
  app=await context.newPage()
  await app.goto(popupUrl)
  await app.getByText('2 of 2 confirmed').waitFor()
  assert.equal(await app.locator('.chat-message.user time').first().getAttribute('datetime'), firstMessageTime)
  assert.deepEqual(posts.slice(4).map(post=>post.author), ['Arjun Khanna','Dev Narayanan'])
  mode.value='pair-retry'
  mode.emptyAnswers=3
  await run('Submit Arjun and Dev at ' + base + '/pair-retry')
  const arjun=app.getByRole('article',{name:'Arjun Khanna'})
  assert.match(await arjun.innerText(),/Failed/)
  const dev=app.getByRole('article',{name:'Dev Narayanan'})
  assert.match(await dev.innerText(),/Submitted/)
  assert.equal(await dev.getByRole('button',{name:'Retry profile'}).count(),0)
  assert.deepEqual(posts.slice(6).map(post=>post.author),['Dev Narayanan'])
  await arjun.getByRole('button',{name:'Retry profile'}).click()
  await app.getByText('2 of 2 confirmed').waitFor()
  assert.deepEqual(posts.slice(6).map(post=>post.author),['Dev Narayanan','Arjun Khanna'])
  assert.match(await dev.innerText(),/Post published successfully\./)
  await app.waitForFunction(async url => !(await chrome.tabs.query({})).some(tab => tab.url === url), base+'/pair-retry')
  assert.equal(await app.getByText('Recent uploads').count(),0)
  await app.getByLabel('Message',{exact:true}).fill('Add Anika Rao also on the same website')
  await app.getByRole('button',{name:'Send',exact:true}).click()
  await app.getByRole('button',{ name: 'Run workflow' }).waitFor()
  assert.equal(await app.getByRole('button',{ name: 'Schedule', exact: true }).count(),1)
  assert.equal(posts.length,8)
  await app.getByRole('button',{ name: 'Run workflow' }).click()
  await app.getByText('1 of 1 confirmed').waitFor()
  assert.equal(await app.getByRole('button',{name:'Run workflow'}).count(),0)
  assert.deepEqual(posts.slice(8).map(post=>post.author),['Anika Rao'])
  const anika = await worker.evaluate(async () => (await chrome.storage.local.get('template:casting-anika-rao'))['template:casting-anika-rao'])
  assert.equal(posts.at(-1).body, anika.fields.find(field => field.id === 'bio').value)
  mode.value='casting'
  await run('Submit Kavya Menon and Rohan Bedi with their saved photos to ' + base + '/casting-form')
  assert.deepEqual(castingPosts.map(post => post.name), ['Kavya Menon','Rohan Bedi'])
  for (const post of castingPosts) {
    const slug = post.name.toLowerCase().replace(' ', '-')
    const profile = await worker.evaluate(async id => (await chrome.storage.local.get(id))[id], 'template:casting-' + slug)
    assert.equal(post.skills, profile.fields.find(field => field.id === 'skills').value)
    for (const [i, role] of ['headshot','portrait','full-length'].entries()) {
      const name = slug + '-' + role + '.jpg'
      assert.equal(post.files[i].name, name)
      assert.deepEqual(post.files[i].bytes, await readFile(resolve('public/casting', name)))
    }
  }
  await worker.evaluate(async () => {
    const key = 'template:casting-kavya-menon'
    const template = (await chrome.storage.local.get(key))[key]
    template.fields.find(f => f.id === 'portrait').value = 'unlinked-photo-in-this-test'
    await chrome.storage.local.set({ [key]: template })
  })
  mode.value='missing-image'
  mode.invalidPlans = 3
  assert.match(await run('Submit Kavya Menon to ' + base + '/casting-missing'), /Needs input: Waist-up portrait/)
  assert.equal(mode.invalidPlans, 0)
  assert.equal(castingPosts.length,2)
  await app.goto(worker.url().replace('background.js','index.html'))
  await app.waitForFunction(async () => (await chrome.storage.local.get('activity:orphan'))['activity:orphan'].status === 'Review Required')
  const sidebar = app.locator('.conversation-sidebar')
  await sidebar.getByRole('button', { name: 'Website preview', exact: true }).waitFor()
  await sidebar.getByRole('button', { name: 'Selenium profile form', exact: true }).waitFor()
  assert.equal(legacyTitleAttempts, 2)
  assert.equal(posts.length,9)
  await app.goto(popupUrl)
  await app.getByLabel('Message',{exact:true}).fill('Unsent draft')
  await app.getByLabel('Message',{exact:true}).press('Shift+Enter')
  assert.equal(await app.getByLabel('Message',{exact:true}).inputValue(),'Unsent draft\n')
  await app.getByRole('button',{name:'New chat',exact:true}).click()
  await app.getByText('What would you like to do?').waitFor()
  assert.equal(await app.getByLabel('Message',{exact:true}).inputValue(),'')
  assert.equal(await app.locator('.chat-message').count(),0)
  await app.getByRole('button',{name:'Chat history',exact:true}).click()
  await app.getByRole('heading',{name:'Saved chats'}).waitFor()
  const history = app.locator('.chat-plan')
  await history.getByRole('button', { name: 'Website preview', exact: true }).waitFor()
  await history.getByRole('button', { name: 'Selenium profile form', exact: true }).click()
  await app.getByText(/and fill Anika Rao’s profile/).waitFor()
  assert.equal(await app.locator('.chat-message time').count(), 0)
  const restoredTitle = await worker.evaluate(async () => (await chrome.storage.local.get('assistantConversation')).assistantConversation.title)
  assert.equal(restoredTitle, 'Selenium profile form')
  assert.equal(legacyTitleAttempts, 2)
  await app.getByRole('button', { name: 'New chat', exact: true }).click()
  await app.getByText('What would you like to do?', { exact: true }).waitFor()
  await app.getByRole('button',{name:'Add website or profile'}).click()
  await app.getByRole('button',{name:'Add website',exact:true}).click()
  await app.getByLabel('Website name').fill('Chat test site')
  await app.getByLabel('Website URL').fill(base + '/new-form')
  await app.getByRole('button',{name:'Save website'}).click()
  await app.getByText('Chat test site saved.').waitFor()
  await app.getByLabel('Message',{exact:true}).fill('Add a new profile')
  await app.getByLabel('Message',{exact:true}).press('Enter')
  await app.getByLabel('Full name').fill('Chat Test Profile')
  await app.getByLabel('Headshot',{exact:true}).setInputFiles('public/casting/kavya-menon-headshot.jpg')
  await app.getByRole('button',{name:'Save profile'}).click()
  await app.getByText('Chat Test Profile saved.').waitFor()
  const composer = app.getByLabel('Message',{exact:true})
  await composer.fill('Submit zo')
  await app.locator('.chat-ghost').getByText('ya Mirza', {exact: false}).waitFor()
  await composer.press('Tab')
  assert.equal(await composer.inputValue(),'Submit Zoya Mirza ')
  await composer.fill('Submit Zoya Mirza to cast')
  await app.locator('.chat-ghost').getByText('ing Profile', {exact: false}).waitFor()
  await composer.press('Tab')
  assert.equal(await composer.inputValue(),'Submit Zoya Mirza to Casting Profile ')
  await composer.press('Enter')
  await app.getByRole('button',{name:'Run workflow'}).waitFor()
  assert.match(await app.locator('.chat-plan').innerText(),/Zoya Mirza/)
  await composer.fill('open Casting Profile and submit tara')
  await app.locator('.chat-ghost').getByText('Noronha', {exact: false}).waitFor()
  assert.equal(await composer.inputValue(),'open Casting Profile and submit tara')
  await composer.press('Tab')
  assert.equal(await composer.inputValue(),'open Casting Profile and submit Tara Noronha ')
  await composer.press('Enter')
  await app.locator('.chat-plan').getByText(/Tara Noronha/).waitFor()
  await composer.fill('open Casting Profile and upload Rohan Bedi profile')
  await composer.press('Enter')
  await app.locator('.chat-plan').getByText('Rohan Bedi · Fill and submit', { exact: true }).waitFor()
  await composer.fill('what is the height of the')
  assert.equal(await app.locator('.chat-ghost').count(), 0)
  await composer.fill('Submit a')
  await app.locator('.chat-ghost').getByText('rjun Khanna', {exact:false}).waitFor()
  assert.equal(await composer.inputValue(),'Submit a')
  await composer.press('Tab')
  assert.equal(await composer.inputValue(),'Submit Arjun Khanna ')
  const savedRecords = Object.values(await worker.evaluate(() => chrome.storage.local.get(null)))
  assert.ok(savedRecords.some(record => record?.name === 'Chat test site' && record.url === base + '/new-form'))
  assert.ok(savedRecords.some(record => record?.name === 'Chat Test Profile' && record.fields.some(field => field.label === 'Headshot' && field.type === 'Image')))
  const message = app.getByLabel('Message', {exact:true})
  const storedCounts = await worker.evaluate(async url => {
    await chrome.storage.local.set({ 'website:disabled-test': { id: 'disabled-test', name: 'Disabled test site', url, enabled: false } })
    const keys = Object.keys(await chrome.storage.local.get(null))
    return { profiles: keys.filter(key => key.startsWith('template:')).length, websites: keys.filter(key => key.startsWith('website:')).length }
  }, base + '/disabled-test')
  async function askCatalog(question) {
    const users = app.locator('.chat-message.user')
    const next = users.nth(await users.count())
    await message.fill(question)
    await app.getByRole('button', { name: 'Send', exact: true }).click()
    await next.waitFor()
    await app.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'hidden' })
    return app.locator('.chat-message.assistant').last().innerText()
  }
  assert.match(await askCatalog('how many profile we have'), new RegExp(`\\b${storedCounts.profiles} saved profiles\\b`))
  assert.match(await askCatalog('can you please provide names'), /Arjun Khanna/)
  assert.match(await askCatalog('how many website we have'), new RegExp(`\\b${storedCounts.websites} saved websites\\b`))
  const websiteNames = await askCatalog('can you please provide names')
  assert.match(websiteNames, /Chat test site/)
  assert.match(websiteNames, /Disabled test site .* \(disabled\)/)
  assert.doesNotMatch(websiteNames, /Arjun Khanna/)
  assert.match(await askCatalog('how many have we registered in Website Master?'), new RegExp(`\\b${storedCounts.websites} saved websites\\b`))
  for (const question of ['name of that profiles', 'i need saved profiles names', 'Can you please provide me a list with names and all?']) {
    assert.match(await askCatalog(question), /Kavya Menon/)
  }
  assert.equal(catalogRetries, 2)
  assert.equal(await app.getByRole('button',{name:'Run workflow'}).count(),0)
  await message.fill('what is the age of zoya mirza?')
  await message.press('Enter')
  await app.getByText('Zoya Mirza is 29 years old.',{exact:true}).waitFor()
  await message.fill('where is she based?')
  await message.press('Enter')
  await app.locator('.chat-message.assistant').last().getByText(/Mumbai/).waitFor()
  await message.fill('what is the performance skill of tara')
  await app.locator('.chat-ghost').getByText('Noronha', {exact:false}).waitFor()
  await message.press('Tab')
  assert.equal(await message.inputValue(),'what is the performance skill of Tara Noronha ')
  await message.press('Enter')
  await app.locator('.chat-message.assistant').last().getByText(/Musical theatre, acoustic guitar/).waitFor()
  await message.fill(`When does check-in close on ${base}/about?`)
  await message.press('Enter')
  await app.getByText('Workshop check-in closes at 18:40 UTC.', { exact: true }).waitFor()
  assert.equal(await app.getByRole('button',{name:'Run workflow'}).count(),0)
  for (const request of ['pick arjun and post that prodile in this website', 'let’s get arjun’s details onto this page']) {
    await message.fill(request)
    await message.press('Enter')
    await app.getByRole('button', { name: 'Run workflow' }).waitFor()
    const plan = app.locator('.chat-plan')
    assert.match(await plan.innerText(), /Arjun Khanna · Fill and submit/)
    assert.ok((await plan.innerText()).includes(base + '/about'))
    await message.fill('okay submit them')
    await message.press('Enter')
    await app.locator('.chat-message.assistant').last().getByText('Your workflow is ready. Choose Run workflow or Schedule.').waitFor()
    assert.equal(await app.getByRole('button', { name: 'Schedule', exact: true }).count(), 1)
    assert.equal(posts.length,9)
    await plan.getByRole('button', { name: 'Cancel', exact: true }).click()
  }
  for (const [draft, suffix] of [
    ['schedule Tara Noronha on perf', 'ormer Intake'],
    ['compare Zoya Mirza with an', 'ika Rao'],
    ['what is the URL of cast', 'ing Profile'],
  ]) {
    await message.fill(draft)
    await app.locator('.chat-ghost').getByText(suffix, {exact:false}).waitFor()
    assert.equal(await message.inputValue(),draft)
  }
  mode.value = 'captured'
  mode.emptyAnswers = 1
  const beforeCapture = posts.length
  await start('Submit Arjun to ' + base + '/captured')
  const captureRow = app.getByRole('article', { name: 'Arjun Khanna' })
  const workflowStatus = app.locator('.chat-log > .chat-working')
  await workflowStatus.getByText('Still matching the saved profile to the form…', { exact: true }).waitFor()
  const waiting = workflowStatus.filter({ hasText: 'Waiting for the website to confirm…' })
  await waiting.waitFor()
  assert.deepEqual(await waiting.evaluate(el => {
    const style = getComputedStyle(el)
    return [style.backgroundColor, style.borderTopWidth, style.borderRadius]
  }), ['rgba(0, 0, 0, 0)', '0px', '0px'])
  const capturedTab = context.pages().find(page => page.url() === base + '/captured')
  await capturedTab.getByRole('heading', { name: 'Profile Payload Captured (Test Submission)' }).waitFor()
  assert.equal(await captureRow.getByText('Running', { exact: true }).count(), 1)
  assert.equal(posts.length, beforeCapture + 1)
  await capturedTab.evaluate(() => window.dispatchEvent(new Event('listing-saved')))
  await captureRow.getByText('Submitted', { exact: true }).waitFor()
  assert.match(await captureRow.innerText(), /Profile Payload Captured \(Test Submission\)/)
  assert.equal(posts.length, beforeCapture + 1)

  mode.value = 'captured-without-listing'
  const resultWithoutListing = await run('Submit Arjun to ' + base + '/captured-without-listing')
  assert.match(resultWithoutListing, /Needs review/)
  assert.match(resultWithoutListing, /check whether the form was received/)
  assert.equal(posts.length, beforeCapture + 2)
  assert.equal(await app.getByRole('button', { name: 'Retry profile' }).count(), 0)

  const beforeApproval = await worker.evaluate(async () => (await chrome.tabs.query({})).map(tab => tab.id))
  await message.fill(classifiedPrompt)
  await app.getByRole('button', {name:'Send', exact:true}).click()
  await app.getByRole('button', {name:'Run workflow'}).waitFor()
  const classifiedPlan = app.locator('.chat-plan').filter({ has: app.getByRole('heading', { name: 'Proposed workflow' }) })
  assert.deepEqual(await classifiedPlan.locator('strong').allTextContents(), batchProfiles.map(name => name + ' · Fill and submit'))
  assert.deepEqual(await classifiedPlan.locator('small').allTextContents(), batchProfiles.map(() => classifiedUrl))
  assert.equal(await classifiedPlan.getByRole('button', { name: 'Schedule', exact: true }).count(), 1)
  assert.deepEqual(await worker.evaluate(async () => (await chrome.tabs.query({})).map(tab => tab.id)), beforeApproval)
  await classifiedPlan.getByRole('button', { name: 'Cancel', exact: true }).click()

  mode.value = 'bare-batch'
  const beforeBatch = posts.length
  const batchUrl = base + '/bare-batch'
  await run('open ' + batchUrl.replace(/^http:\/\//, '') + ' and upload Rohan Bedi, Zoya Mirza, Dev Narayanan, and Tara Noronha.')
  await app.getByText('4 of 4 confirmed', { exact: true }).waitFor()
  assert.deepEqual(posts.slice(beforeBatch).map(post => post.author), batchProfiles)
  assert.ok(unrelatedQuestionAttempts >= 2)
  assert.equal(await worker.evaluate(async url => Object.entries(await chrome.storage.local.get(null))
    .filter(([key, value]) => key.startsWith('website:') && value.url === url).length, batchUrl), 1)
  console.log('Passed native toolbar popup, background execution across popup closure, multi-profile empty-answer recovery, single-profile retry without duplicate submissions, explicit website opening, drafts, image uploads, follow-up details and uncertain receipts.')
} finally {
  await context?.close()
  await new Promise(resolve => server.close(resolve))
  await rm(root, { recursive: true, force: true })
}
