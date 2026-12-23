import { CalendarDays, Monitor, PanelLeftClose, PanelLeftOpen, PanelsTopLeft, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Heading } from "./components";
import { errorMessage, store } from "./data";
// import { Websites } from './Masters'
// import { Profiles } from './Profiles'
// import { mediaStore, type Media } from './media'
import { seedCastingProfiles } from "./casting";
// import { Workflow, type Run } from './Workflow'
import { OpenTabs } from "./OpenTabs";
import { UtopiaGuide } from "./UtopiaGuide";
import { AssistantChat, RouterSettings } from "./assistant/Chat";
import { ModelPhotoPicker } from "./assistant/ModelPhotoPicker";
import type { ModelPhotoFolder } from "./media";
// import { PostScheduler } from './assistant/PostScheduler'
// import { ScheduleList } from './assistant/Scheduler'
import { ModelSchedulePreview } from "./assistant/Scheduler";
import { recoverAssistantRuns } from "./assistant/runner";
import "./styles.css";

// import { Activity as ActivityIcon, Workflow as WorkflowIcon } from 'lucide-react'
// const navigation = [
//   ['Overview', LayoutDashboard],
//   ['Website Master', Globe], ['Profiles', ContactRound],
//   ['Workflow Configuration', WorkflowIcon], ['Activity History', ActivityIcon],
// ] as const
type WorkspaceSection = "Schedules" | "Utopia Guide" | "Tryst";
type Section = "AI Assistant" | "Settings" | WorkspaceSection;
// type Records = Awaited<ReturnType<typeof store.read>>

const sectionHashes = { "AI Assistant": "#assistant", "Utopia Guide": "#utopia-guide", Tryst: "#open-tabs" } as const;
const releaseVersion = globalThis.chrome?.runtime?.getManifest?.().version;

function sectionFromHash(hash: string) {
  if (hash === sectionHashes["AI Assistant"]) return "AI Assistant";
  if (hash === sectionHashes["Utopia Guide"]) return "Utopia Guide";
  if (hash === sectionHashes["Tryst"]) return "Tryst";
}

/* function History({ entries, compact = false, activeId, notify }: {
  entries: Activity[]; compact?: boolean; activeId?: string; notify?: (message: string, error?: boolean) => void
}) {
  const [filter, setFilter] = useState('')
  const shown = entries.filter(entry => !filter || entry.status === filter)
  return <section className="panel history">
    {!compact && <div className="panel-head"><h2>Workflow records</h2><select aria-label="Filter by status" value={filter} onChange={event => setFilter(event.target.value)}>
      <option value="">All statuses</option>{['Pending', 'Running', 'Review Required', 'Completed', 'Failed', 'Cancelled'].map(status => <option key={status}>{status}</option>)}
    </select></div>}
    {!shown.length ? <Empty>{filter ? 'No workflows match this status.' : 'No workflows yet. Start one to see its activity here.'}</Empty> :
      <div className="table-wrap"><table><thead><tr><th>Website / Template</th><th>Started</th><th>Status</th>{!compact && <th>Details</th>}</tr></thead><tbody>
        {shown.map(entry => <tr key={entry.id}>
          <td><strong>{entry.website}</strong><small>{entry.template}</small></td>
          <td>{new Date(entry.started).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</td>
          <td><StatusBadge status={entry.status} /></td>
          {!compact && <td>{entry.receipt && <blockquote><p>{entry.receipt.text}</p><small>{entry.receipt.url}</small><small>{new Date(entry.receipt.confirmedAt).toLocaleString()}</small></blockquote>}{entry.error && <p>{entry.error}</p>}{entry.issues.map(issue => <small key={issue}>{issue}</small>)}
            {!entry.assistantRunning && entry.id !== activeId && ['Pending', 'Running', 'Review Required'].includes(entry.status) && <div className="flex flex-wrap gap-2 mt-2">
              {entry.applied && <button className="button secondary small" onClick={() => void store.save('activity', { ...entry, status: 'Completed' }).catch(error => notify?.(errorMessage(error), true))}>Mark submitted</button>}
              <button className="button secondary small" onClick={() => void store.save('activity', { ...entry, status: 'Cancelled' }).catch(error => notify?.(errorMessage(error), true))}>Cancel record</button>
            </div>}
            {!entry.receipt && !entry.error && !entry.issues.length && <span className="muted">—</span>}
          </td>}
        </tr>)}
      </tbody></table></div>}
  </section>
} */

function App() {
  const [section, setSection] = useState<Section>(() => sectionFromHash(location.hash) ?? "Schedules");
  const [visitedWorkspaces, setVisitedWorkspaces] = useState(() => new Set<Section>([section]));
  const [photoFolderUpdate, setPhotoFolderUpdate] = useState<ModelPhotoFolder>();
  const [photoFolderSaving, setPhotoFolderSaving] = useState(false);
  function openWorkspace(next: WorkspaceSection) {
    setVisitedWorkspaces((previous) => (previous.has(next) ? previous : new Set([...previous, next])));
    setSection(next);
  }
  const [chatSidebar, setChatSidebar] = useState<HTMLDivElement | null>(null);
  const main = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (main.current) main.current.scrollTop = 0;
    window.scrollTo(0, 0);
  }, [section]);
  useEffect(() => {
    const showSection = () => {
      const next = sectionFromHash(location.hash);
      if (next === "Utopia Guide") {
        setVisitedWorkspaces((previous) => (previous.has(next) ? previous : new Set([...previous, next])));
      }
      if (next) setSection(next);
    };
    window.addEventListener("hashchange", showSection);
    return () => window.removeEventListener("hashchange", showSection);
  }, []);
  useEffect(() => {
    const hash = section === "AI Assistant" || section === "Utopia Guide" || section === "Tryst" ? sectionHashes[section] : "";
    history.replaceState(null, "", location.pathname + location.search + hash);
  }, [section]);
  // const [records, setRecords] = useState<Records>({ websites: [], templates: [], activity: [] })
  // const [media, setMedia] = useState<Media[]>([])
  // const [run, setRun] = useState<Run>()
  // const [selected, setSelected] = useState('')
  const [toast, setToast] = useState<{ message: string; error: boolean }>();
  const notify = useCallback((message: string, error = false) => setToast({ message, error }), []);
  // const refreshMedia = useCallback(async () => setMedia(await mediaStore.list()), [])

  useEffect(() => {
    if (!globalThis.chrome?.storage) {
      notify("Open this dashboard through the installed Chrome extension.", true);
      return;
    }
    void store.seed().catch((error) => notify(errorMessage(error), true));
    void recoverAssistantRuns().catch((error) => notify(errorMessage(error), true));
    void seedCastingProfiles().catch((error) => notify(errorMessage(error), true));
  }, [notify]);

  useEffect(() => {
    if (!toast || toast.error) return;
    const id = setTimeout(() => setToast(undefined), 5000);
    return () => clearTimeout(id);
  }, [toast]);

  /* const recent = [...records.activity].sort((left, right) => right.started.localeCompare(left.started))
  const stats = [
    { label: 'Enabled websites', value: records.websites.filter(site => site.enabled).length, icon: Globe, tone: 'indigo' },
    { label: 'Saved profiles', value: records.templates.length, icon: ContactRound, tone: 'mint' },
    { label: 'Completed workflows', value: records.activity.filter(entry => entry.status === 'Completed').length, icon: ShieldCheck, tone: 'blue' },
  ] as const */

  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem("sidebar-collapsed") === "1";
    } catch {
      return false;
    }
  });
  function toggleSidebar() {
    const next = !sidebarCollapsed;
    try {
      localStorage.setItem("sidebar-collapsed", next ? "1" : "0");
    } catch {
      /* ignore */
    }
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const doc = document as Document & { startViewTransition?: (callback: () => void) => void };
    if (!reduceMotion && typeof doc.startViewTransition === "function") {
      doc.startViewTransition(() => {
        flushSync(() => setSidebarCollapsed(next));
      });
    } else {
      setSidebarCollapsed(next);
    }
  }
  const showSettingsNav = section === "Settings";
  const shellClass = (section === "AI Assistant" ? "shell chat-shell" : section === "Schedules" ? "shell settings-shell workspace-shell schedules-shell" : showSettingsNav ? "shell settings-shell" : "shell settings-shell workspace-shell") + (sidebarCollapsed ? " sidebar-collapsed" : "");

  return (
    <div className={shellClass}>
      <aside className="sidebar">
        <div className="sidebar-header">
          <div className="brand">
            <img src="./icons/dashboard-bot.svg" alt="" />
            <span className="brand-text">
              Smart Browser<small>Assistant</small>
            </span>
          </div>
          <button type="button" className="sidebar-toggle" aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!sidebarCollapsed} data-tooltip={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={toggleSidebar}>
            {sidebarCollapsed ? <PanelLeftOpen size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}
          </button>
        </div>
        <nav aria-label="Workspace" className="workspace-nav">
          <button aria-current={section === "Schedules" ? "page" : undefined} aria-label="Skip the Games" data-tooltip={sidebarCollapsed ? "Skip the Games" : undefined} onClick={() => openWorkspace("Schedules")}>
            <CalendarDays />
            <span className="nav-label">Skip the Games</span>
          </button>
          <button aria-current={section === "Utopia Guide" ? "page" : undefined} aria-label="Utopia Guide" data-tooltip={sidebarCollapsed ? "Utopia Guide" : undefined} onClick={() => openWorkspace("Utopia Guide")}>
            <Monitor />
            <span className="nav-label">Utopia Guide</span>
          </button>
          <button aria-current={section === "Tryst" ? "page" : undefined} aria-label="Tryst" data-tooltip={sidebarCollapsed ? "Tryst" : undefined} onClick={() => setSection("Tryst")}>
            <PanelsTopLeft />
            <span className="nav-label">Tryst</span>
          </button>
        </nav>
        <div ref={setChatSidebar} className="conversation-sidebar" />
        <nav aria-label="Dashboard sections" className="settings-nav">
          <button aria-current={section === "Settings" ? "page" : undefined} aria-label="Set up" data-tooltip={sidebarCollapsed ? "Set up" : undefined} onClick={() => setSection("Settings")}>
            <Sparkles />
            <span className="nav-label">Set up</span>
          </button>
        </nav>
      </aside>
      <div className="main-shell">
        {showSettingsNav && (
          <>
            <div className="breadcrumb">
              <strong>Set up</strong>
            </div>
            <nav aria-label="Settings pages" className="settings-tabs">
              <button aria-current={section === "Settings" ? "page" : undefined} onClick={() => setSection("Settings")}>
                General
              </button>
              {/* {navigation.map(([name, Icon]) => <button key={name} aria-current={section === name ? 'page' : undefined} onClick={() => setSection(name)}><Icon size={16} />{name}</button>)} */}
            </nav>
          </>
        )}
        <main ref={main}>
          <div hidden={section !== "AI Assistant"} className="dashboard-chat">
            <AssistantChat sidebar={chatSidebar} showSidebarHistory={section === "AI Assistant"} openChat={() => setSection("AI Assistant")} openSettings={() => setSection("Settings")} />
          </div>
          {/* {section === 'Overview' && <>
          <Heading title="Overview" description="Manage saved data and review what goes into each website." />
          <section className="hero"><div className="hero-copy"><h2>Fill forms with<br className="hero-break" /> saved templates.</h2><p>Open a configured website, review the matches, and apply your saved values.</p></div>
            <div className="hero-graphic" aria-hidden="true"><div className="graphic-window"><div className="graphic-top"><i /><i /><i /></div><div className="graphic-content"><div /><div /><div /><div /></div></div><div className="graphic-check"><ScanLine size={32} /></div></div>
          </section>
          <div className="stats">{stats.map(({ label, value, icon: Icon, tone }) => <div className="panel stat" key={label}><span className={`tile-icon ${tone}`}><Icon size={19} /></span><strong>{value}</strong><span>{label}</span></div>)}</div>
          <div className="section-title"><h2>Configured websites</h2></div>
          <section className="panel overview-sites">
            {!records.websites.length && <Empty>No websites configured.</Empty>}
            {records.websites.slice(0, 4).map(site => <article className="record" key={site.id}><span className="tile-icon"><Globe size={19} /></span><div className="record-info"><h3>{site.name}</h3><p>{demoWebsites.some(item => item.id === site.id && item.url === site.url) ? 'Local demo website' : site.url}</p></div>
            </article>)}
          </section>
          <div className="section-title"><h2>Recent activity</h2></div>
          <History compact entries={recent.slice(0, 4)} />
        </>} */}
          {/* {section === 'Website Master' && <Websites records={records.websites} notify={notify} />}
        {section === 'Profiles' && <Profiles records={records.templates} media={media} refresh={refreshMedia} notify={notify} />}
        <div hidden={section !== 'Workflow Configuration'}><Workflow websites={records.websites} templates={records.templates} media={media} selected={selected} setSelected={setSelected} run={run} setRun={setRun} notify={notify} /></div>
        {section === 'Activity History' && <><Heading title="Activity History" description="Review workflow status, validation issues, and errors." /><History entries={recent} activeId={run?.activity.id} notify={notify} /></>} */}
          {visitedWorkspaces.has("Utopia Guide") && (
            <div hidden={section !== "Utopia Guide"}>
              <UtopiaGuide notify={notify} photoFolderUpdate={photoFolderUpdate} folderSaving={photoFolderSaving} />
            </div>
          )}
          {section === "Tryst" && <OpenTabs />}
          {visitedWorkspaces.has("Schedules") && (
            <div hidden={section !== "Schedules"}>
              <div className="schedules-page">
                <ModelSchedulePreview onNotify={notify} active={section === "Schedules"} photoFolderUpdate={photoFolderUpdate} savingPhotoFolder={photoFolderSaving} />
                {/* <PostScheduler notify={notify} embedded />
            <ScheduleList defaultToToday onError={message => notify(message, true)} /> */}
              </div>
            </div>
          )}
          {section === "Settings" && (
            <>
              <Heading title="Settings" description="Manage your model photos and Ollama connection." />
              <RouterSettings notify={notify} />
              <section className="panel model-photo-settings" aria-labelledby="model-photo-settings-title">
                <div className="panel-head">
                  <h2 id="model-photo-settings-title">Model photos</h2>
                </div>
                <div className="editor-body">
                  <p id="model-photo-folder-help">Choose the folder that contains all the individual model photo folders.</p>
                  <ModelPhotoPicker disabled={photoFolderSaving} onSavingChange={setPhotoFolderSaving} onFolderSaved={setPhotoFolderUpdate} />
                </div>
              </section>
            </>
          )}
        </main>
        <footer className="release-footer">
          {releaseVersion && <span className="release-version">Version {releaseVersion}</span>}
          <time dateTime="2026-12-23">23 Dec 2026</time>
        </footer>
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
