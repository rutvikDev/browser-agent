# Architecture

## Development phases

1. Build the Manifest V3 shell and responsive React dashboard.
2. Add Chrome storage for websites and templates and IndexedDB storage for media.
3. Add three loopback demo pages, inspect native controls, and propose deterministic mappings.
4. Require review before filling, validate values, and track workflow status through manual submission.
5. Build the packaged extension and verify it in a separate browser profile against the demo forms.

## Modules

| Module | Responsibility |
| --- | --- |
| `public/manifest.json`, `src/popup.tsx`, and `src/background.ts` | Open a native toolbar chat popup. The extension service worker owns planning, per-profile execution, status updates, and recovery independently of popup lifetime. |
| `src/main.tsx`, `Masters.tsx`, `components.tsx`, `styles.css` | Render the dashboard, configuration editors, media library, activity history, and settings. |
| `src/data.ts` | Define record types, demo records, URL rules, permission scopes, and Chrome storage operations. |
| `src/media.ts` | Validate selected file types and sizes, and store local copies in IndexedDB. |
| `src/Workflow.tsx` and `src/navigation.ts` | Request host access, wait for an approved page to load, manage review, and persist activity status. |
| `src/form.ts` | Inspect native controls and supported Google Forms questions, suggest template mappings, check proposed assignments, and apply reviewed values. |
| `src/attachments.ts` | Match template images to eligible file inputs and transfer approved files into the reviewed document in chunks. |
| `src/assistant/Chat.tsx`, `router.ts` and `ollama.ts` | Select the AI connection, interpret requests and show the proposed plan. The default provider calls the Ollama chat API over HTTPS. |
| `native/freellmapi.ps1` and `register.ps1` | Register the Windows helper for the installed extension ID, read a current-user protected unified key and call the fixed loopback chat endpoint. |
| `src/assistant/runner.ts` and `page.ts` | Map live fields using the model, validate source IDs, fill and verify the selected controls, follow eligible page actions and record the submission outcome. |
| `demo/server.mjs` and `demo/forms/` | Serve five loopback demo forms, including the two casting profile pages. Form submission shows an in-tab acknowledgement. |

## Data and permissions

Chrome local storage keeps websites, templates, and activity under individual record keys. IndexedDB stores files under unique IDs and templates reference those IDs. Removing a library file leaves the template’s reference visibly unresolved. The dashboard holds the live form review in memory. If it closes during review, use Activity History to close the interrupted record or confirm an already-applied run after manual submission.

The extension has `storage`, `scripting` and `nativeMessaging` permissions. Chrome grants optional host access after a user gesture. Multiple configured URLs under the same scheme and hostname share the grant. The scan waits for the configured page to finish loading. Google Forms can use an equivalent responder URL if its form ID, explicit account selection, and prefill parameters match. During apply, the workflow checks that the saved site is enabled, targets the previously scanned document at its exact loaded URL, and compares the current field structure with the reviewed structure.

The scan returns labels, field types, options, and validation state. Saved values and selected images are sent to the reviewed document when the user applies its mappings. Password inputs and fields marked as authentication or payment credentials are excluded from automatic writes. For images, Chrome’s isolated extension context stages chunks from the local library and builds a `FileList` for an eligible file input. The extension preserves existing file selections and clears the staged chunks after apply. The script checks candidate values before applying them, then emits `input` and `change` events so regular page handlers can respond. If a page removes a target control during apply, the extension stops and reports that earlier values may have been applied.

Templates and media use Chrome profile storage. The extension's manifest grants access to the configured Ollama host. A Chrome session rule removes the Origin header only from the extension's own POST requests to the Ollama chat endpoint, which rejects requests carrying a Chrome extension origin. The optional Windows connector reads the FreeLLMAPI unified key from a current-user DPAPI-protected credential. The optional direct OpenRouter connection uses a session-only key. The selected provider receives the conversation, catalog, selected profile text and page control descriptions. Only the extension executes browser actions. The model selects from discovered controls and supplied destinations. Submitted images travel directly to the selected website. A publish attempt with an uncertain outcome requires checking the target tab before starting another job.

Chrome API references are available in the [Scripting API documentation](https://developer.chrome.com/docs/extensions/reference/api/scripting) and [Permissions API documentation](https://developer.chrome.com/docs/extensions/reference/api/permissions).
