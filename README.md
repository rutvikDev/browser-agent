# Smart Browser Assistant

Smart Browser Assistant is a Chrome extension for filling profiles and publishing posts on authorized websites. Its toolbar opens AI chat. The dashboard also offers the original manual workflow for reviewing individual field mappings.

## Install locally

Use Node.js 22.12 or newer and Chrome 120 or newer.

1. Run `npm ci` and `npm run build` from this folder.
2. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked**.
3. Select the `dist` folder. Open **Smart Browser Assistant** from Chrome’s extensions menu. You can pin it to the toolbar.
4. Run `npm run demo` in a separate terminal to start the local demo forms on `127.0.0.1:4173`.

After rebuilding, use **Reload** on the extension’s Chrome settings card. Click the toolbar icon to open the chat popup. Its **Open dashboard** button opens the full workspace.

## View open browser tabs

In Smart Browser Assistant, open **Tryst** in the dashboard sidebar and click **Scan browser windows**. The extension lists only tabs on `tryst.link` or a subdomain. It checks each browser window and uses Tab Search wherever supported. In other browsers it briefly selects likely Tryst tabs to verify their addresses and restores the previous selection.

When building on Windows, `npm run build` bundles the tab reader installer. On a new Windows computer, load the built extension and click **Download Windows installer** on the **Tryst** page. Open the downloaded file, click **Install**, and return to **Tryst → Scan browser windows**. The download filename supplies the Chrome extension ID. If you use a copy of `windows-tab-reader/install-tab-reader.exe` from the release folder, paste the ID from the Smart Browser Assistant card in `chrome://extensions`. Builds without the Windows compiler keep the installer from `dist` when its bundled native sources match.

To register the reader using Windows PowerShell 5.1 or PowerShell 7, run the following from the built extension folder.

```powershell
.\windows-tab-reader\register-open-tabs.ps1 -ExtensionId YOUR_EXTENSION_ID
```

Allow the extension to connect to the tab reader when Chrome prompts. Chrome starts the reader automatically when you scan. The scan displays titles from open windows across browser profiles on the desktop.

The reader gets titles from Windows accessibility on demand and displays them locally. It supports native tab strips in Chromium and Firefox-based browsers, including Chrome, Microsoft Edge, Firefox, and AdsPower SunBrowser. Some browsers and layouts, such as collapsed tab groups, may omit tabs from the accessibility tree. Expand a collapsed group and scan again to include those tabs.

For a standalone viewer, run `.\native\register-open-tabs.ps1` without an extension ID and open **Chrome Tab Titles** from the Windows Start menu.

## Use AI chat

To schedule a workflow, choose **Schedule** in its preview or ask for a future submission. Add one row for each date and time. Chrome runs the approved workflow in the background at each time, or after reopening if it was closed when a run was due. Use **Schedules** to check results or cancel pending runs. Open a profile in **Profiles** to see its pending schedule count.

1. Click the extension icon. **Settings → AI provider** defaults to **Ollama**, which runs `gemma4:e2b` at `https://harmonics-botany-duration.ngrok-free.dev/` without a key. Choose **Ollama** in Settings if you previously selected another provider and want to switch. The Windows FreeLLMAPI connector and OpenRouter are also available in Settings.
2. Return to **AI Assistant** and describe a task, for example “Pick Arjun and post his profile on this website.” Open chat from the toolbar on the form page to use “this website,” or name a saved website or paste its form URL. For a draft, ask it to fill the form for review.

   Ask about saved profiles, linked files, or the content of a website by name or URL. For a website Chrome has yet to grant access to, choose **Read website** when prompted.

   To visit a site yourself, ask “Open Casting Profile” and select **Open website** in the reply.

3. Check the profile, destination URL, instructions and submission mode for each job. Click **Run workflow** to authorize the batch. You can close the popup and reopen it to see progress. **Stop** ends further actions. Each profile has one **Open website** button to view its destination.
4. The model reads the available controls at runtime. The extension applies the selected data and photos, verifies the entries and follows supported same-site steps. For publish requests it attempts the selected submit action once. A recognized confirmation marks the job completed. Check the destination tab when the outcome is uncertain.

An approved run or schedule adds a new URL to **Website Master**. Chat shows **Run workflow** and **Schedule** for posting requests, including requests for previously used websites. The AI scans and maps the live form each time.

If a site needs a detail missing from the saved profile, reply in chat with that value. Check the updated plan, then run it to start a fresh attempt for that destination.

If the AI repeatedly returns an unreadable plan for an explicit submission or draft with a matching profile and website, chat can still show that exact pairing for review. The selected provider maps the live form after you start the workflow.

When a workflow shows **Draft ready**, ask “Submit the form” in the same chat and confirm with **Submit form**. The assistant submits the existing draft in its original tab. If a draft is no longer linked to the chat, prepare it again before asking the assistant to submit it.

For a form such as Selenium's Web form that sends selected files by name in a GET request, the extension attaches the photo and leaves the form open for review. After you approve submission, the website receives the form values and photo filename. A website must accept the file bytes to complete a photo upload.

The assistant uses background website tabs while filling forms and closes unattended tabs after confirmation. On the local Casting Profile and Performer Intake pages, **Recent uploads** shows the last five submissions for that form. The demo website stores the profiles and photos in the current browser. Activity History retains the confirmation text, URL, and time. If the website gives no recognizable confirmation, the job needs review. The extension stores the last 40 chat messages locally, and a follow-up like “Add Anika Rao also on the same website” can reuse the last confirmed destination. FreeLLMAPI handles upstream selection and failover. The optional direct OpenRouter connection retries temporary AI errors up to twice. If a profile fails before advancing or submitting the form, **Retry profile** runs only that profile and destination.

The selected AI provider receives chat text and catalog information. During a job the model also receives the selected profile’s text values and the available page controls. Images travel directly to the target form.

To test without an API key, run `npx playwright install chromium` and `npm run test:assistant`. The test uses an isolated browser, scripted OpenRouter replies, and a local HTTP server that receives the submitted posts.

With the local Windows gateway running, `node tests/local-gateway.browser.mjs` checks a live draft through the installed extension and adds a 35-second delay while the popup is closed. Run `node tests/unsaved-profile.browser.mjs` after building to submit fictional casting profiles to a fresh local site absent from Website Master. The test requires live FreeLLMAPI responses for both planning and field mapping, then compares every submitted value and photo with the saved profile. Run `node tests/selenium-profile.browser.mjs` to check profile correction and upload requests on Selenium's public demo. With the demos running on `localhost:8090`, `node tests/crimson-profile.browser.mjs` checks the persisted Rohan Bedi listing, and `node tests/midnight-workflow.browser.mjs` checks the Arjun workflow preview, confirmed submission, scheduling, and browser error handling.

## Local FreeLLMAPI installation

To connect to a separate FreeLLMAPI server, select **Settings → AI provider → Remote FreeLLMAPI**, enter its HTTPS API URL and unified key, and select **Save connection**. Chrome stores the key for the current browser session.

The gateway lives in the sibling `freellmapi` folder. It listens on `http://127.0.0.1:3001/v1`. After a reboot, run `npm run start -w server` from that folder. Open the local dashboard at `http://127.0.0.1:3001/` to inspect provider health or add another provider. The extension requests `auto:fast` first and uses `auto:smart` when a model reply fails validation. The Windows connector waits up to three minutes per request. Closing the popup leaves an active request running. **Stop** closes its native connection.

The Windows connector and dashboard credentials are under `%LOCALAPPDATA%\SmartBrowserAssistant\FreeLLMAPI`. Chrome loads the connector only for the registered extension ID. The unified key and local dashboard password are encrypted for the current Windows user. To sign in, use `owner@assistant.local`. To copy its password in PowerShell, run `(Import-Clixml (Join-Path $env:LOCALAPPDATA 'SmartBrowserAssistant/FreeLLMAPI/dashboard-login.xml')).GetNetworkCredential().Password | Set-Clipboard`. The dashboard’s **Keys** page shows the unified API key. If you rotate it, run `native/register.ps1 -ExtensionId <your-extension-id> -UpdateKey` in PowerShell 7 and paste the new key at its masked prompt. Moving the unpacked extension requires registering its new ID from `chrome://extensions`.

## Try the manual workflow

1. In **Workflow Configuration**, select **Product Portal** and **Sample product & event**.
2. Click **Open & scan** and grant access to the local demo host when Chrome asks. The form opens in a background tab.
3. Review the proposed values and required-field notices. Change a field’s template selection or choose **Leave as is**.
4. Click **Apply values**, then **View website tab**. If you paired a library image with **Product image** in the template, choose **Apply and attach 1 image** during review. Otherwise choose an image in the form’s picker. Click **Submit demo** to see an in-tab confirmation.
5. Return to the dashboard and click **Mark submitted**. The resulting activity record appears in **Activity History**.

Open **Profiles** to add details and up to three photos to a profile. You can also select saved images or add a Video detail in the profile dialog. The workflow review suggests compatible images for visible standard file inputs. You can change the proposed files, then apply to attach them. Videos and custom upload pickers use the website’s own attachment flow. The review provides download links for manual selection.

The first dashboard launch with casting profiles included adds ten editable fictional actor and actress templates and thirty generated JPEGs. The templates use the same fields, and each has a linked headshot, portrait, and full-length photo. Open a row in **Profiles** to edit its details or preview and download its photos.

To try the same casting template on two differently labeled forms, select **Casting Profile** or **Performer Intake** in **Workflow Configuration**. Choose a casting template, click **Open & scan**, then **Apply and attach 3 images**. Both pages are listed on the local demo homepage. Submitting either form displays a confirmation in its tab.

To use your own form, add its exact page URL in **Website Master**. Add an optional login email or username and password in that website's editor. Credentials are saved in this Chrome profile for the exact website entry, can be replaced or removed, and are cleared if its URL changes or the website is deleted. During an approved workflow, the extension detects a visible sign-in form even when the login page has an unusual path or appears at the requested URL. It uses saved credentials when available. Otherwise, the chat pauses and shows a masked login form; you can also reply with `Email: ...` and `Password: ...`, or `email@example.com / password`, to save the login and resume. A credential reply may include an explicit request such as `also upload Zoya`; that profile is added once to the same website's workflow. If the user supplied a login URL but has not approved a workflow, the extension uses the single saved form on that origin or an active same-origin form link on the login page to prepare a preview. The local demo login URLs for ports 9403 and 9501 through 9503 and 9601 through 9603 also resolve to their matching form pages. Chat history shows only a redacted credential message. The password is stored in Chrome extension storage, so protect access to this Chrome profile. For sites whose upload form cannot be identified from a login link, save the upload form URL in Website Master. The extension accepts HTTPS and local HTTP on `localhost` or `127.0.0.1`.

For Google Forms, save the responder link ending in `/viewform`. Name your template fields after the questions, and use the displayed choice label for multiple-choice and linear-scale questions. If Chrome redirects to sign-in, complete sign-in in the website tab and start the workflow again.

## Test cases

| Scenario                             | Expected result                                                                                                                                                                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Product Portal                       | Proposes title, description, category, date, and featured checkbox. With an image mapped to Product image, applying the workflow attaches that image. Otherwise it reports the required attachment. Submit the completed demo yourself.                            |
| Inventory Management                 | Maps item name, quantity, location, notes, and availability. Reports the missing batch identifier. Mapping a value that violates the batch format blocks the apply step before values are written.                                                                 |
| Event Registration                   | Maps attendee name, date, time, venue, and attendance. Shows the color picker as a manual field and leaves the required confirmation unchecked.                                                                                                                    |
| Casting Profile and Performer Intake | Use the same casting template on both pages. Expect eight text or choice fields to match and three images to attach to the differently labeled file fields.                                                                                                        |
| Form changes                         | Navigate the opened tab to another page or reload it after review. Applying values should fail and the replacement page should stay untouched.                                                                                                                     |
| Google Forms                         | On an authorized responder form, verify that question names are used for short answers, paragraphs, dates, and single-choice questions. A redirect to the same form with Google account routing can be scanned. A redirect to a different form stops the workflow. |
| Website permissions                  | Disable a site to remove it from the workflow selector. Revoke host access in Website Master and check that Chrome requires access to run a new workflow. Demo sites share one host grant.                                                                         |
| Media management                     | Add an image and video, verify the previews, associate them with a template, and reload the dashboard. Remove a referenced file and check that the template and workflow report its absence.                                                                       |
| Activity                             | Cancel a run, finish a submitted run, or start one while the demo server is stopped. Check the corresponding statuses and details in Activity History.                                                                                                             |

## Scope

Implemented are the dashboard, website and template management, local media library, browser permissions, deterministic form matching, review and validation, manual submission tracking, and five local demo forms. The Dashboard Settings page can restore missing demo records.

The prototype handles visible native form controls in the top-level document and Google Forms multiple-choice and linear-scale questions. AI chat also supports basic contenteditable post editors and up to ten same-origin steps per job. Custom file pickers, embedded frames, shadow-root widgets, login challenges and unrecognized confirmation screens may require user interaction. The manual workflow records the user’s submission confirmation. Activity retains validation notes from the last check.

See [Architecture](ARCHITECTURE.md) for the module layout and data flow.
