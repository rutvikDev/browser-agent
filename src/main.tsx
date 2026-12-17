import { Activity as ActivityIcon, ArrowRight, ArrowUpRight, BookOpen, CalendarClock, ChevronRight, ContactRound, Globe, LayoutDashboard, Plus, ScanLine, Settings2, ShieldCheck, Workflow as WorkflowIcon, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AssistantChat, RouterSettings } from "./assistant/Chat";
import { ExecutionStatusBar } from "./assistant/ExecutionStatusBar";
import { recoverAssistantRuns } from "./assistant/runner";
import { ModelSchedulePreview } from "./assistant/Scheduler";
import { seedCastingProfiles } from "./casting";
import { Empty, Heading, StatusBadge } from "./components";
import { clearAllExtensionStorage, demoWebsites, errorMessage, storageResetEpoch, store, type Activity } from "./data";
import { Websites } from "./Masters";
import { mediaStore, type Media } from "./media";
import { Profiles } from "./Profiles";
import "./styles.css";
import { UtopiaGuide } from "./UtopiaGuide";
import { Workflow, type Run } from "./Workflow";

const navigation = [
  ["Overview", LayoutDashboard],
  ["Website Master", Globe],
  ["Profiles", ContactRound],
  ["Workflow Configuration", WorkflowIcon],
  ["Activity History", ActivityIcon],
] as const;
type WorkspaceSection = "Schedules";
type Section = (typeof navigation)[number][0] | "AI Assistant" | "Settings" | "Utopia Guide" | WorkspaceSection;
type Records = Awaited<ReturnType<typeof store.read>>;

const sectionHashes = { "AI Assistant": "#assistant", "Utopia Guide": "#utopia-guide" } as const;

function sectionFromHash(hash: string) {
  if (hash === sectionHashes["AI Assistant"]) return "AI Assistant";
  if (hash === sectionHashes["Utopia Guide"]) return "Utopia Guide";
}

function History({ entries, compact = false, activeId, notify }: { entries: Activity[]; compact?: boolean; activeId?: string; notify?: (message: string, error?: boolean) => void }) {
  const [filter, setFilter] = useState("");
  const shown = entries.filter((entry) => !filter || entry.status === filter);
  return (
    <section className="panel history">
      {!compact && (
        <div className="panel-head">
          <h2>Workflow records</h2>
          <select aria-label="Filter by status" value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="">All statuses</option>
            {["Pending", "Running", "Review Required", "Completed", "Failed", "Cancelled"].map((status) => (
              <option key={status}>{status}</option>
            ))}
          </select>
        </div>
      )}
      {!shown.length ? (
        <Empty>{filter ? "No workflows match this status." : "No workflows yet. Start one to see its activity here."}</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Website / Template</th>
                <th>Started</th>
                <th>Status</th>
                {!compact && <th>Details</th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((entry) => (
                <tr key={entry.id}>
                  <td>
                    <strong>{entry.website}</strong>
                    <small>{entry.template}</small>
                  </td>
                  <td>{new Date(entry.started).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</td>
                  <td>
                    <StatusBadge status={entry.status} />
                  </td>
                  {!compact && (
                    <td>
                      {entry.receipt && (
                        <blockquote>
                          <p>{entry.receipt.text}</p>
                          <small>{entry.receipt.url}</small>
                          <small>{new Date(entry.receipt.confirmedAt).toLocaleString()}</small>
                        </blockquote>
                      )}
                      {entry.error && <p>{entry.error}</p>}
                      {entry.issues.map((issue) => (
                        <small key={issue}>{issue}</small>
                      ))}
                      {!entry.assistantRunning && entry.id !== activeId && ["Pending", "Running", "Review Required"].includes(entry.status) && (
                        <div className="flex flex-wrap gap-2 mt-2">
                          {entry.applied && (
                            <button className="button secondary small" onClick={() => void store.save("activity", { ...entry, status: "Completed" }).catch((error) => notify?.(errorMessage(error), true))}>
                              Mark submitted
                            </button>
                          )}
                          <button className="button secondary small" onClick={() => void store.save("activity", { ...entry, status: "Cancelled" }).catch((error) => notify?.(errorMessage(error), true))}>
                            Cancel record
                          </button>
                        </div>
                      )}
                      {!entry.receipt && !entry.error && !entry.issues.length && <span className="muted">—</span>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function App() {
  const [section, setSection] = useState<Section>(() => sectionFromHash(location.hash) ?? "Schedules");
  const [visitedWorkspaces, setVisitedWorkspaces] = useState(() => new Set<Section>([section]));
  function openWorkspace(next: WorkspaceSection) {
    setVisitedWorkspaces((previous) => (previous.has(next) ? previous : new Set([...previous, next])));
    setSection(next);
  }
  const [chatSidebar, setChatSidebar] = useState<HTMLDivElement | null>(null);
  const main = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (main.current) main.current.scrollTop = 0;
  }, [section]);
  useEffect(() => {
    const showSection = () => {
      const next = sectionFromHash(location.hash);
      if (next) setSection(next);
    };
    window.addEventListener("hashchange", showSection);
    return () => window.removeEventListener("hashchange", showSection);
  }, []);
  useEffect(() => {
    const hash = section === "AI Assistant" || section === "Utopia Guide" ? sectionHashes[section] : "";
    history.replaceState(null, "", location.pathname + location.search + hash);
  }, [section]);
  const [records, setRecords] = useState<Records>({ websites: [], templates: [], activity: [] });
  const [media, setMedia] = useState<Media[]>([]);
  const [run, setRun] = useState<Run>();
  const [selected, setSelected] = useState("");
  const [toast, setToast] = useState<{ message: string; error: boolean }>();
  const notify = useCallback((message: string, error = false) => setToast({ message, error }), []);
  const refreshMedia = useCallback(async () => setMedia(await mediaStore.list()), []);

  useEffect(() => {
    let mounted = true;
    const load = async () => {
      try {
        const saved = await store.read();
        if (mounted) setRecords(saved);
      } catch (error) {
        if (mounted) notify(errorMessage(error), true);
      }
    };
    if (!globalThis.chrome?.storage) {
      notify("Open this dashboard through the installed Chrome extension.", true);
      return;
    }
    chrome.storage.onChanged.addListener(load);
    void store
      .seed()
      .then(load)
      .catch((error) => notify(errorMessage(error), true));
    void recoverAssistantRuns().catch((error) => notify(errorMessage(error), true));
    void seedCastingProfiles()
      .finally(refreshMedia)
      .catch((error) => notify(errorMessage(error), true));
    return () => {
      mounted = false;
      chrome.storage.onChanged.removeListener(load);
    };
  }, [refreshMedia, notify]);

  useEffect(() => {
    if (!toast || toast.error) return;
    const id = setTimeout(() => setToast(undefined), 5000);
    return () => clearTimeout(id);
  }, [toast]);

  const recent = [...records.activity].sort((left, right) => right.started.localeCompare(left.started));
  const stats = [
    { label: "Enabled websites", value: records.websites.filter((site) => site.enabled).length, icon: Globe, tone: "indigo", target: "Website Master" },
    { label: "Saved profiles", value: records.templates.length, icon: ContactRound, tone: "mint", target: "Profiles" },
    { label: "Completed workflows", value: records.activity.filter((entry) => entry.status === "Completed").length, icon: ShieldCheck, tone: "blue", target: "Activity History" },
  ] as const;

  const showSettingsNav = section !== "AI Assistant" && section !== "Schedules" && section !== "Utopia Guide";

  return (
    <div className={section === "AI Assistant" ? "shell chat-shell" : section === "Schedules" ? "shell settings-shell workspace-shell schedules-shell" : section === "Utopia Guide" ? "shell settings-shell workspace-shell" : "shell settings-shell"}>
      <aside className="sidebar">
        <button className="brand" onClick={() => setSection("AI Assistant")}>
          <img src="./icons/assistant-48.png" alt="" />
          <span>
            Smart Browser<small>Assistant</small>
          </span>
        </button>
        <nav aria-label="Workspace" className="workspace-nav">
          <button aria-current={section === "Schedules" ? "page" : undefined} onClick={() => openWorkspace("Schedules")}>
            <CalendarClock size={17} />
            Templates &amp; Scheduling
          </button>
          <button aria-current={section === "Utopia Guide" ? "page" : undefined} onClick={() => setSection("Utopia Guide")}>
            <BookOpen size={17} />
            Utopia Guide
          </button>
        </nav>
        <div ref={setChatSidebar} className="conversation-sidebar" />
        <nav aria-label="Dashboard sections" className="settings-nav">
          <button onClick={() => setSection("Settings")}>
            <Settings2 size={18} />
            Settings
          </button>
        </nav>
      </aside>
      <div className="main-shell">
        {showSettingsNav && (
          <>
            <div className="breadcrumb">
              <strong>Settings</strong>
            </div>
            <nav aria-label="Settings pages" className="settings-tabs">
              <button aria-current={section === "Settings" ? "page" : undefined} onClick={() => setSection("Settings")}>
                General
              </button>
              {navigation.map(([name, Icon]) => (
                <button key={name} aria-current={section === name ? "page" : undefined} onClick={() => setSection(name)}>
                  <Icon size={16} />
                  {name}
                </button>
              ))}
            </nav>
          </>
        )}
        <main ref={main}>
          {section !== "AI Assistant" && <ExecutionStatusBar />}
          <div hidden={section !== "AI Assistant"} className="dashboard-chat">
            <AssistantChat sidebar={chatSidebar} showSidebarHistory={section === "AI Assistant"} showStatusBar={section === "AI Assistant"} openChat={() => setSection("AI Assistant")} openSettings={() => setSection("Settings")} />
          </div>
          {section === "Overview" && (
            <>
              <Heading
                title="Overview"
                description="Manage saved data and review what goes into each website."
                action={
                  <button className="button secondary" onClick={() => setSection("Activity History")}>
                    <ActivityIcon size={17} /> View activity
                  </button>
                }
              />
              <section className="hero">
                <div className="hero-copy">
                  <h2>
                    Fill forms with
                    <br className="hero-break" /> saved templates.
                  </h2>
                  <p>Open a configured website, review the matches, and apply your saved values.</p>
                  <button className="button hero-button" onClick={() => setSection("Workflow Configuration")}>
                    Start workflow <ArrowRight size={18} />
                  </button>
                </div>
                <div className="hero-graphic" aria-hidden="true">
                  <div className="graphic-window">
                    <div className="graphic-top">
                      <i />
                      <i />
                      <i />
                    </div>
                    <div className="graphic-content">
                      <div />
                      <div />
                      <div />
                      <div />
                    </div>
                  </div>
                  <div className="graphic-check">
                    <ScanLine size={32} />
                  </div>
                </div>
              </section>
              <div className="stats">
                {stats.map(({ label, value, icon: Icon, tone, target }) => (
                  <button className="panel stat" key={label} onClick={() => setSection(target)}>
                    <span className={`tile-icon ${tone}`}>
                      <Icon size={19} />
                    </span>
                    <ArrowUpRight size={16} className="stat-arrow" />
                    <strong>{value}</strong>
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              <div className="section-title">
                <div>
                  <h2>Configured websites</h2>
                  <p>Choose a website to prepare a workflow.</p>
                </div>
                <button className="button secondary small" onClick={() => setSection("Website Master")}>
                  <Plus size={17} /> Manage websites
                </button>
              </div>
              <section className="panel overview-sites">
                {!records.websites.length && <Empty>Add a website in Website Master to get started.</Empty>}
                {records.websites.slice(0, 4).map((site) => (
                  <article className="record" key={site.id}>
                    <span className="tile-icon">
                      <Globe size={19} />
                    </span>
                    <div className="record-info">
                      <h3>{site.name}</h3>
                      <p>{demoWebsites.some((item) => item.id === site.id && item.url === site.url) ? "Local demo website" : site.url}</p>
                    </div>
                    <button
                      className="button secondary small"
                      disabled={!site.enabled}
                      onClick={() => {
                        setSelected(site.id);
                        setSection("Workflow Configuration");
                      }}
                    >
                      {site.enabled ? "Use website" : "Disabled"} <ChevronRight size={16} />
                    </button>
                  </article>
                ))}
              </section>
              <div className="section-title">
                <h2>Recent activity</h2>
                <button className="button secondary small" onClick={() => setSection("Activity History")}>
                  View history <ArrowRight size={16} />
                </button>
              </div>
              <History compact entries={recent.slice(0, 4)} />
            </>
          )}
          {section === "Website Master" && <Websites records={records.websites} notify={notify} />}
          {section === "Profiles" && <Profiles records={records.templates} media={media} refresh={refreshMedia} notify={notify} />}
          <div hidden={section !== "Workflow Configuration"}>
            <Workflow websites={records.websites} templates={records.templates} media={media} selected={selected} setSelected={setSelected} run={run} setRun={setRun} notify={notify} />
          </div>
          {section === "Activity History" && (
            <>
              <Heading title="Activity History" description="Review workflow status, validation issues, and errors." />
              <History entries={recent} activeId={run?.activity.id} notify={notify} />
            </>
          )}
          {section === "Utopia Guide" && <UtopiaGuide notify={notify} />}
          {visitedWorkspaces.has("Schedules") && (
            <div hidden={section !== "Schedules"}>
              <div className="schedules-page">
                <ModelSchedulePreview onNotify={notify} />
                {/* <PostScheduler notify={notify} embedded />
            <ScheduleList defaultToToday onError={message => notify(message, true)} /> */}
              </div>
            </div>
          )}
          {section === "Settings" && (
            <>
              <Heading title="Settings" description="Manage websites, profiles, workflows, and your AI connection." />
              <RouterSettings notify={notify} />
              <section className="panel">
                <div className="record">
                  <span className="tile-icon">
                    <Globe size={20} />
                  </span>
                  <div className="record-info">
                    <h3>Local demo data</h3>
                    <p>
                      Restore missing sample websites and the sample template. Start the demo server with <code>npm run demo</code>.
                    </p>
                  </div>
                  <button
                    className="button secondary small"
                    onClick={async () => {
                      try {
                        await store.loadDemo();
                        notify("Demo data is ready.");
                      } catch (error) {
                        notify(errorMessage(error), true);
                      }
                    }}
                  >
                    Restore demo data
                  </button>
                </div>
                <div className="record">
                  <span className="tile-icon mint">
                    <ShieldCheck size={20} />
                  </span>
                  <div className="record-info">
                    <h3>Data and permissions</h3>
                    <p>Templates, activity, and media are stored in this Chrome profile. Manage browser host access in Website Master.</p>
                  </div>
                  <div className="chat-tools">
                    <button className="button secondary small" onClick={() => setSection("Website Master")}>
                      Manage access
                    </button>
                    <button
                      className="button secondary small"
                      onClick={async () => {
                        try {
                          const response = await chrome.runtime.sendMessage({ channel: "reset-storage" }).catch(() => undefined);
                          if (!response?.ok) {
                            await clearAllExtensionStorage();
                            await chrome.storage.local.set({ storageResetEpoch });
                          }
                          location.reload();
                        } catch (error) {
                          notify(errorMessage(error), true);
                        }
                      }}
                    >
                      Clear all storage
                    </button>
                  </div>
                </div>
              </section>
            </>
          )}
        </main>
      </div>
      {toast && (
        <div className={`toast ${toast.error ? "error" : ""}`} role={toast.error ? "alert" : "status"}>
          {toast.message}
          <button className="icon-button" onClick={() => setToast(undefined)} aria-label="Dismiss message">
            <X size={17} />
          </button>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
