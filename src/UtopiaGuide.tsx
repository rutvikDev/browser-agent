import { ChevronDown, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { defaultModelScheduleUrl, defaultModelScheduleZone, fetchModelSchedule, modelScheduleSettingsKey, modelsForDate, type ModelScheduleFeed, type ModelScheduleSettings } from "./assistant/modelSchedule";
import { UtopiaModelPhotos } from "./assistant/UtopiaModelPhotos";
import { loadUtopiaPhotoChoices, utopiaFirstName as firstName, utopiaPhotoModels, utopiaWeek, type UtopiaPhotoChoices, type UtopiaPhotoModel } from "./assistant/utopiaPhotos";
import { claimUtopiaRun, readUtopiaSchedule, recordUtopiaRun, saveUtopiaSchedule, takeDueUtopiaRun, utopiaRunStatusKey, utopiaScheduleKey, type UtopiaRunStatus, type UtopiaSchedule } from "./assistant/utopiaSchedule";
import { errorMessage, hostPermission } from "./data";
import { modelPhotoFolderStore, utopiaModelPhotoStore, type ModelPhotoFolder, type UtopiaModelPhoto } from "./media";

const contributedThreads = "https://utopiaguide.pl/forums/index.php?find-threads/contributed";
const weekDateFormat = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
function replyTemplate(hasLila: boolean) {
  return `
<p>Good Afternoon, UG Members!<br>
To request an appointment, please text or WhatsApp (preferred) at <a href="tel:+13477269305">(347) 726-9305</a>.</p>
<p><br></p>
<p>Photos &amp; Schedule: <a href="http://www.bellefemme.fun/">www.Bellefemme.fun</a><br>
Follow us: @Bellefemme0_</p>
<p><strong>Donations for each Models is</strong></p>
<ul>
  <li>Incall: $400/hour and 300/half hour)</li>
  ${hasLila ? "<li>Lila=500/hr and 400/half hour)</li>" : ""}
  <li>Outcall: $600/hour (min 2 hours) + Uber</li>
  ${hasLila ? "<li>Lila - $700/hour (min 2 hours) + Uber</li>" : ""}
</ul>
<p><strong>First Time Client Special</strong></p>
<p>$50 off a 1 hour session</p>
<p>To receive the discount, your first message must follow the instructions below.</p>
<p>Messages that do not follow them will not receive the discount. <strong>No exceptions.</strong></p>
<p><br></p>
<p><strong>First Time Clients Please Read</strong></p>
<p>When messaging my assistant, please include:</p>
<p>1. Your name<br>
2. The date and time you’d like to see the model<br>
3. How long you’d like to meet<br>
4. Mention which model you are intrested in<br>
5. Where you found ad</p>
<p><br></p>
<p>CHOOSE and provide One screening option from below</p>
<p>Screening Options</p>
<p>1. Screenshot of an account on Tryst, ***, P411, UtopiaGuide, AMP, or similar</p>
<p>2. A reference</p>
<p>3. A selfie with thumbs up</p>
<p>4. If none of these work, let us know and another option will be provided</p>
<p>Your feedback helps bring back favorites, welcome new faces, and unlock member perks.</p>
`.trim();
}

function calendarDate(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function scheduleMarkup(feed: ModelScheduleFeed, formatName: (name: string) => string, includeLocations = false) {
  const dates = [...new Set(feed.schedules.map((row) => row.date))].sort();
  const format = new Intl.DateTimeFormat("en-US", { month: "long", weekday: "long", timeZone: "UTC" });
  const text = document.createElement("span");
  return dates
    .map((date) => {
      const day = Number(date.slice(-2));
      const suffix = day >= 11 && day <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[day % 10] ?? "th");
      const parts = format.formatToParts(new Date(`${date}T00:00:00Z`));
      const month = parts.find((part) => part.type === "month")?.value;
      const weekday = parts.find((part) => part.type === "weekday")?.value;
      const lines = modelsForDate(feed, date).flatMap(model => {
        const name = formatName(model.name);
        const entries = includeLocations ? model.locations.map(location => `${name} - ${location}`) : [name];
        return entries.map(entry => {
          text.textContent = entry;
          return text.innerHTML;
        });
      });
      return `<p><br></p><p><strong>${month} ${day}${suffix} — ${weekday}</strong></p><p>${lines.join("<br>")}</p>`;
    })
    .join("");
}

type DraftPhoto = { name: string; data: string };

function readPhoto(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function modelDraftPhotos(feed: ModelScheduleFeed, preview: UtopiaPhotoChoices) {
  const models = utopiaPhotoModels(feed);
  const displayNames = models.map(model => firstName(model.name));
  const folder = models.length ? await modelPhotoFolderStore.read() : undefined;
  const choices = await loadUtopiaPhotoChoices(models, folder, preview);
  const selected: DraftPhoto[] = [];
  const missing: string[] = [];
  for (const model of models) {
    const name = firstName(model.name);
    const photo = choices.get(model.key)?.photo;
    const data = photo && (await readPhoto(photo.blob).catch(() => ""));
    if (data) selected.push({ name, data });
    else missing.push(name);
  }
  return { selected, missing, displayNames, choices, folder };
}

function monthRange(months: number, today = new Date()) {
  const start = new Date(today.getFullYear(), today.getMonth() - months, 1);
  const lastDay = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
  start.setDate(Math.min(today.getDate(), lastDay));
  return { from: calendarDate(start), through: calendarDate(today) };
}

async function waitForForumPage(tabId: number, previousUrl?: string) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete" && tab.url && tab.url !== previousUrl) {
      const url = new URL(tab.url);
      if (url.origin !== new URL(contributedThreads).origin) {
        throw new Error("Utopia Guide did not open the requested forum page.");
      }
      return url.href;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("The Utopia Guide page did not finish loading.");
}

async function draftThread(url: string, windowId: number, template: string, previousTemplates: string[], modelNames: string[], photos: DraftPhoto[]) {
  const tab = await chrome.tabs.create({ url, active: false, windowId });
  if (tab.id === undefined) throw new Error("Could not open the thread tab.");
  await waitForForumPage(tab.id);
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    args: [template, previousTemplates, modelNames, photos],
    func: async (template: string, previousTemplates: string[], modelNames: string[], photos: DraftPhoto[]) => {
      const normalize = (value: string) => value.replace(/[1-5]\.\s+/g, "").replace(/\s+/g, "");
      const parser = new DOMParser();
      const previous = previousTemplates.map((html) => normalize(parser.parseFromString(html, "text/html").body.textContent ?? ""));
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const editor = Array.from(document.querySelectorAll<HTMLElement>('form[action*="add-reply"] .fr-element[contenteditable="true"]')).find((candidate) => candidate.getClientRects().length);
        if (editor) {
          if (editor.querySelector("video, iframe, .fr-attachment")) return "existing";
          const current = normalize(editor.textContent ?? "");
          const images = Array.from(editor.querySelectorAll("img"));
          const priorPhotoNames = images.map((image) => image.closest("p, div")?.previousElementSibling?.textContent?.trim() ?? "");
          const generatedPhotos = images.length > 0 && images.every((image, index) => (image.src.startsWith("data:image/jpeg;base64,") || /^full:\d+$/.test(image.dataset.attachment ?? "")) && modelNames.includes(priorPhotoNames[index])) && new Set(priorPhotoNames).size === images.length && previous.some((text) => current === text + normalize(priorPhotoNames.join("")));
          if (images.length ? !generatedPhotos : current && !previous.includes(current)) return "existing";
          editor.focus();
          const selection = window.getSelection();
          if (!selection) return "unavailable";
          const range = document.createRange();
          range.selectNodeContents(editor);
          selection.removeAllRanges();
          selection.addRange(range);
          const blocks = photos.map((photo) => {
            const heading = document.createElement("strong");
            heading.textContent = photo.name;
            heading.style.fontSize = "24px";
            heading.style.color = "inherit";
            const image = document.createElement("img");
            image.src = photo.data;
            image.alt = photo.name;
            return `<p><br></p><p style="text-align: center">${heading.outerHTML}</p><p style="text-align: center">${image.outerHTML}</p>`;
          });
          document.execCommand("insertHTML", false, template + blocks.join(""));
          if (!editor.textContent?.includes("Good Afternoon, UG Members!")) return "unavailable";
          editor.scrollIntoView({ block: "center" });
          const inlineImages = Array.from(editor.querySelectorAll("img"));
          if (photos.some((photo) => !inlineImages.some((image) => image.alt === photo.name && image.src === photo.data))) {
            return "photo-failed";
          }

          // Remove only files created by the previous Draft Post attachment workflow.
          const form = editor.closest("form");
          const generatedFiles = Array.from(form?.querySelectorAll<HTMLElement>("[data-attachment-id]") ?? []).filter((row) => Array.from(row.querySelectorAll("a, [title]")).some((label) => /^Utopia-[\p{L}\p{N}-]+-\d+\.jpg$/u.test(label.getAttribute("title") ?? label.textContent?.trim() ?? "")));
          for (const row of generatedFiles) {
            const remove = row.querySelector<HTMLElement>('.js-attachmentAction[data-action="delete"], .js-attachmentDelete, button[data-action="delete"]');
            if (!remove) return "attachment-cleanup-failed";
            remove.click();
            const deadline = Date.now() + 5_000;
            while (row.isConnected && Date.now() < deadline) {
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            if (row.isConnected) return "attachment-cleanup-failed";
          }
          return "drafted";
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      return "unavailable";
    },
  });
  return result ?? "unavailable";
}

async function utopiaCalendarSettings() {
  const saved = (await chrome.storage.local.get(modelScheduleSettingsKey))[modelScheduleSettingsKey] as ModelScheduleSettings | undefined;
  return saved ?? { url: defaultModelScheduleUrl, timezone: defaultModelScheduleZone };
}

async function draftScheduleSettings(requestAccess: boolean) {
  const schedule = await utopiaCalendarSettings();
  const origins = [...new Set([...hostPermission(contributedThreads).origins, ...hostPermission(schedule.url).origins])];
  const granted = requestAccess ? await chrome.permissions.request({ origins }) : await chrome.permissions.contains({ origins });
  if (!granted) {
    throw new Error("Allow Chrome access to Utopia Guide and the model schedule API to draft replies.");
  }
  return schedule;
}

async function openRecentThreads(months: number, schedule: ModelScheduleSettings, preview: UtopiaPhotoChoices) {
  const range = monthRange(months);
  const feed = await fetchModelSchedule(schedule);
  const { feed: week } = utopiaWeek(feed);
  const hasLila = week.schedules.some(({ model }) => /(?:^|[^\p{L}\p{N}])lila(?=$|[^\p{L}\p{N}])/iu.test(model.name));
  const base = replyTemplate(hasLila);
  const alternate = replyTemplate(!hasLila);
  const scheduleHtml = scheduleMarkup(week, firstName);
  const photos = await modelDraftPhotos(week, preview);
  const template = base + scheduleHtml;
  const fullNameSchedule = scheduleMarkup(feed, (name) => name, true);
  const priorSchedule = scheduleMarkup(feed, firstName, true);
  const priorWeekSchedule = scheduleMarkup(week, firstName, true);
  const previousTemplates = [base, alternate].flatMap(reply => [
    reply, reply + scheduleHtml, reply + priorSchedule, reply + fullNameSchedule, reply + priorWeekSchedule,
  ]);
  const tab = await chrome.tabs.create({ url: contributedThreads });
  const tabId = tab.id;
  if (tabId === undefined) throw new Error("Could not open the Utopia Guide tab.");

  const origin = new URL(contributedThreads).origin;
  const opened = new Set<string>();
  const visited = new Set<string>();
  const drafts: Promise<string>[] = [];
  let current = await waitForForumPage(tabId);
  while (!visited.has(current)) {
    visited.add(current);
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const heading = document.querySelector("h1")?.textContent ?? "";
        const rows = Array.from(document.querySelectorAll(".structItem--thread")).flatMap((row) => {
          const link = row.querySelector<HTMLAnchorElement>('.structItem-title a[href*="threads/"]');
          const time = row.querySelector<HTMLTimeElement>(".structItem-cell--latest time");
          const id = link?.href.match(/\.([0-9]+)(?:\/|$)/)?.[1];
          if (!link || !time || !id) return [];
          const timestamp = time.dataset.time ? Number(time.dataset.time) * 1000 : Date.parse(time.dateTime);
          if (!Number.isFinite(timestamp)) return [];
          const latest = time.closest<HTMLAnchorElement>("a[href]")?.href;
          return [{ id, title: link.textContent ?? "", latest: latest ?? link.href.replace(/\/?$/, "/latest"), timestamp }];
        });
        const next = document.querySelector<HTMLAnchorElement>("a.pageNav-jump--next, a.pageNavSimple-el--next")?.href;
        return { heading, rows, next };
      },
    });
    if (!result || !/threads with (?:your posts|posts by)/i.test(result.heading)) {
      throw new Error("Could not read Threads with your posts. Check the Utopia Guide tab and sign in if prompted.");
    }
    const datedRows = result.rows.map((row) => ({ ...row, date: calendarDate(new Date(row.timestamp)) }));
    for (const row of datedRows) {
      if (/discussion/i.test(row.title)) continue;
      if (!/belle\s*femme/i.test(row.title)) continue;
      if (row.date < range.from || row.date > range.through || opened.has(row.id)) continue;
      if (new URL(row.latest).origin !== origin) continue;
      opened.add(row.id);
      drafts.push(draftThread(row.latest, tab.windowId, template, previousTemplates, photos.displayNames, photos.selected).catch(() => "unavailable"));
    }

    // The contributed listing is ordered by latest activity. Once a page is
    // entirely older than the cutoff, the remaining pages are older too.
    if (datedRows.length && datedRows.every((row) => row.date < range.from)) break;
    if (!result.next || visited.has(result.next)) break;
    const next = new URL(result.next);
    if (next.origin !== origin || !next.search.startsWith("?find-threads/contributed")) break;
    await chrome.tabs.update(tabId, { url: next.href });
    current = await waitForForumPage(tabId, current);
  }
  return { results: await Promise.all(drafts), missingPhotos: photos.missing, feed, choices: photos.choices, folder: photos.folder };
}

export function UtopiaGuide({ notify, photoFolderUpdate, folderSaving }: {
  notify: (message: string, error?: boolean) => void;
  photoFolderUpdate?: ModelPhotoFolder;
  folderSaving: boolean;
}) {
  const [months, setMonths] = useState(1);
  const [opening, setOpening] = useState(false);
  const [time, setTime] = useState("");
  const [daily, setDaily] = useState<UtopiaSchedule>();
  const [lastRun, setLastRun] = useState<UtopiaRunStatus>();
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [feed, setFeed] = useState<ModelScheduleFeed>();
  const [folder, setFolder] = useState<ModelPhotoFolder>();
  const [loadingModels, setLoadingModels] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const [choices, setChoices] = useState<UtopiaPhotoChoices>(() => new Map());
  const preview = useRef<UtopiaPhotoChoices>(new Map());
  const loadedFolderUpdate = useRef(photoFolderUpdate);

  const refreshModels = useCallback(async (requestAccess = false) => {
    setLoadingModels(true);
    setPhotoError("");
    try {
      const settings = await utopiaCalendarSettings();
      if (requestAccess && !await chrome.permissions.request(hostPermission(settings.url))) {
        throw new Error("Allow Chrome access to the model schedule API to load the photo table.");
      }
      const [scheduleFeed, photoFolder] = await Promise.all([fetchModelSchedule(settings), modelPhotoFolderStore.read()]);
      setFeed(scheduleFeed);
      setFolder(photoFolder);
      const models = utopiaPhotoModels(utopiaWeek(scheduleFeed).feed);
      const next = await loadUtopiaPhotoChoices(models, photoFolder, loadedFolderUpdate.current === photoFolderUpdate ? preview.current : undefined);
      loadedFolderUpdate.current = photoFolderUpdate;
      preview.current = next;
      setChoices(next);
    } catch (reason) {
      setPhotoError(errorMessage(reason));
    } finally {
      setLoadingModels(false);
    }
  }, [photoFolderUpdate]);

  useEffect(() => {
    function loadWhenVisible() {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", loadWhenVisible);
      void refreshModels();
    }
    document.addEventListener("visibilitychange", loadWhenVisible);
    loadWhenVisible();
    return () => document.removeEventListener("visibilitychange", loadWhenVisible);
  }, [refreshModels]);

  async function changePhoto(model: UtopiaPhotoModel, photo?: UtopiaModelPhoto) {
    await utopiaModelPhotoStore.save(model.key, photo);
    const next = new Map(preview.current).set(model.key, { photo, manual: Boolean(photo) });
    preview.current = next;
    setChoices(next);
    if (photo) return;
    const automatic = await loadUtopiaPhotoChoices([model], folder);
    const updated = new Map([...preview.current, ...automatic]);
    preview.current = updated;
    setChoices(updated);
  }

  const draftPost = useCallback(
    async (historyMonths: number, scheduled = false) => {
      setOpening(true);
      const report = async (message: string, error = false) => {
        notify(message, error);
        if (scheduled) await recordUtopiaRun(message, error);
      };
      try {
        const settings = await draftScheduleSettings(!scheduled);
        const run = await navigator.locks.request("utopia-drafting", { ifAvailable: true }, (lock) =>
          lock ? openRecentThreads(historyMonths, settings, preview.current) : undefined);
        if (!run) {
          await report("Draft Post is already running.", true);
          return;
        }
        if (!scheduled) {
          setFeed(run.feed);
          setFolder(run.folder);
          preview.current = run.choices;
          setChoices(run.choices);
          setPhotoError("");
        }
        const { results, missingPhotos } = run;
        if (!results.length) {
          await report("No threads matched the selected post history.");
          return;
        }
        const photoFailures = results.filter((result) => result === "photo-failed").length;
        const cleanupFailures = results.filter((result) => result === "attachment-cleanup-failed").length;
        const drafted = results.filter((result) => result === "drafted").length + photoFailures + cleanupFailures;
        const existing = results.filter((result) => result === "existing").length;
        const unavailable = results.length - drafted - existing;
        const messages = [`Filled ${drafted} of ${results.length} reply editors.`];
        if (existing) messages.push(`Kept ${existing} existing ${existing === 1 ? "draft" : "drafts"}.`);
        if (unavailable) messages.push(`Could not fill ${unavailable} ${unavailable === 1 ? "editor" : "editors"}.`);
        if (photoFailures) messages.push(`Could not finish adding photos in ${photoFailures} ${photoFailures === 1 ? "reply" : "replies"}.`);
        if (cleanupFailures) messages.push(`Could not remove old generated attachments in ${cleanupFailures} ${cleanupFailures === 1 ? "reply" : "replies"}.`);
        if (missingPhotos.length) messages.push(`No clear front-facing photo found for ${missingPhotos.join(", ")}.`);
        await report(messages.join(" "), unavailable > 0 || photoFailures > 0 || cleanupFailures > 0);
      } catch (error) {
        await report(errorMessage(error), true);
      } finally {
        setOpening(false);
      }
    },
    [notify],
  );

  const runDueDraft = useCallback(() => {
    void takeDueUtopiaRun()
      .then((historyMonths) => {
        if (historyMonths !== undefined) return draftPost(historyMonths, true);
      })
      .catch((error) => notify(errorMessage(error), true));
  }, [draftPost, notify]);

  useEffect(() => {
    void readUtopiaSchedule()
      .then((schedule) => {
        if (!schedule) return;
        setDaily(schedule);
        setTime(schedule.time);
        setMonths(schedule.months);
      })
      .catch((error) => notify(errorMessage(error), true));
    void chrome.storage.local.get(utopiaRunStatusKey).then((values) => setLastRun(values[utopiaRunStatusKey] as UtopiaRunStatus | undefined));
    const update = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local") return;
      if (utopiaScheduleKey in changes) setDaily(changes[utopiaScheduleKey].newValue as UtopiaSchedule | undefined);
      if (utopiaRunStatusKey in changes) setLastRun(changes[utopiaRunStatusKey].newValue as UtopiaRunStatus | undefined);
    };
    chrome.storage.onChanged.addListener(update);
    const url = new URL(location.href);
    const id = url.searchParams.get("utopiaRun");
    if (id) {
      url.searchParams.delete("utopiaRun");
      history.replaceState(null, "", url);
      void claimUtopiaRun(id)
        .then((historyMonths) => {
          if (historyMonths !== undefined) return draftPost(historyMonths, true);
        })
        .catch((error) => notify(errorMessage(error), true));
    } else runDueDraft();
    window.addEventListener("focus", runDueDraft);
    return () => {
      window.removeEventListener("focus", runDueDraft);
      chrome.storage.onChanged.removeListener(update);
    };
  }, [draftPost, notify, runDueDraft]);

  useEffect(() => {
    if (!daily?.nextRunAt) return;
    const timer = window.setTimeout(runDueDraft, Math.max(0, daily.nextRunAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [daily, runDueDraft]);

  async function updateSchedule(enable: boolean) {
    setSavingSchedule(true);
    try {
      const next = enable ? { time, months } : undefined;
      if (enable) await draftScheduleSettings(true);
      setDaily(await saveUtopiaSchedule(next));
      notify(enable ? `Daily drafting scheduled for ${time} local time.` : "Daily drafting turned off.");
    } catch (error) {
      notify(errorMessage(error), true);
    } finally {
      setSavingSchedule(false);
    }
  }

  const week = feed && utopiaWeek(feed);
  return (
    <div className="schedules-page utopia-page">
      <section className="panel schedule-models manual-run utopia-week" aria-labelledby="utopia-week-title">
        <div className="panel-head">
          <h2 id="utopia-week-title">This week</h2>
          <button type="button" className="button secondary small" disabled={opening || folderSaving || loadingModels} onClick={() => void refreshModels(true)}>
            <RefreshCw size={15} aria-hidden="true" /> Refresh models
          </button>
        </div>
        {photoError && <p className="notice error" role="alert">{photoError}</p>}
        {week ? <div className="schedule-table utopia-week-table">
          <table role="table" aria-label="This week’s scheduled models">
            <thead role="rowgroup"><tr role="row"><th scope="col">Date</th><th scope="col">Models</th></tr></thead>
            <tbody role="rowgroup">{week.dates.map(date => {
              const models = modelsForDate(week.feed, date);
              return <tr key={date} role="row">
                <th scope="row" role="rowheader"><time dateTime={date}>{weekDateFormat.format(new Date(date + "T00:00:00Z"))}</time></th>
                <td role="cell">{models.length ? models.map(model => model.name).join(", ") :
                  <span className="schedule-feedback">{date < week.feed.from || date > week.feed.to ? "Schedule unavailable" : "No models scheduled"}</span>}</td>
              </tr>;
            })}</tbody>
          </table>
        </div> : !photoError && <p className="empty" role="status">Loading scheduled models…</p>}
      </section>
      <UtopiaModelPhotos models={week ? utopiaPhotoModels(week.feed) : []} choices={choices} folder={folder} loading={loadingModels}
        disabled={opening || folderSaving} onPhotoChange={changePhoto} />
      <section className="panel utopia-draft-controls" aria-label="Draft controls">
        <div className="record utopia-toolbar utopia-draft-row" role="group" aria-labelledby="utopia-manual-title">
          <h2 id="utopia-manual-title">Manual run</h2>
          <div className="utopia-controls">
            <label>
              Post history
              <span className="utopia-select">
                <select value={months} disabled={opening} onChange={(event) => setMonths(Number(event.target.value))}>
                  <option value={1}>Last month</option>
                  <option value={2}>Last 2 months</option>
                  <option value={3}>Last 3 months</option>
                  <option value={6}>Last 6 months</option>
                </select>
                <ChevronDown size={16} aria-hidden="true" />
              </span>
            </label>
            <button className="button primary" disabled={opening || loadingModels || folderSaving} onClick={() => void draftPost(months)}>
              {opening ? "Checking threads…" : "Draft Post"}
            </button>
          </div>
        </div>
        <div className="record utopia-toolbar utopia-draft-row" role="group" aria-labelledby="utopia-automation-title">
          <h2 id="utopia-automation-title">Automation</h2>
          <div className="utopia-controls">
            <label>
              Daily time
              <input type="time" value={time} disabled={savingSchedule} onChange={(event) => setTime(event.target.value)} />
            </label>
            <button className="button secondary" disabled={!time || savingSchedule} onClick={() => void updateSchedule(true)}>
              Save schedule
            </button>
            {daily && (
              <>
                <button className="button secondary" disabled={savingSchedule} onClick={() => void updateSchedule(false)}>
                  Turn off
                </button>
              </>
            )}
          </div>
          {(daily || lastRun) && (
            <div className="utopia-status" role="status">
              {daily && <span>{daily.nextRunAt ? `Next draft ${new Date(daily.nextRunAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : `Daily at ${daily.time}`}</span>}
              {lastRun && <span title={new Date(lastRun.at).toLocaleString()}>Last run · {lastRun.message}</span>}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
